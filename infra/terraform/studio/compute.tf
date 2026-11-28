variable "worker_count" {
  type        = number
  default     = 0
  description = "Number of optional t3.medium agent nodes in addition to the control-plane node."
  validation {
    condition     = contains([0, 1, 2], var.worker_count)
    error_message = "Choose 0, 1 or 2 optional worker nodes."
  }
}

locals {
  control_address = cidrhost(aws_subnet.node.cidr_block, 4)
  worker_roster   = "${local.prefix}/k3s-workers"
  control_user_data = base64gzip(templatefile("${path.module}/bootstrap.sh.tftpl", {
    region         = var.region
    parameter_name = aws_ssm_parameter.keys["cluster"].name
    api_url        = aws_apigatewayv2_api.studio.api_endpoint
    private_ip     = local.control_address
    join_name      = aws_ssm_parameter.worker_join.name
    roster_name    = local.worker_roster
    common_runtime = file("${path.module}/k3s-runtime.sh")
    prune_script   = file("${path.module}/worker-prune.py")
    collector_gz   = base64gzip(file("${path.module}/../../../application/collector/collector.mjs"))
    cache_gz       = base64gzip(file("${path.module}/../../kubernetes/cache.yaml"))
    manifest_gz    = base64gzip(file("${path.module}/../../kubernetes/kubernetes.yaml"))
  }))
  worker_roster_arn = "${local.base_arn}:ssm:${var.region}:${data.aws_caller_identity.here.account_id}:parameter${local.worker_roster}"
}

# Public IPv4 allows package and AWS API access without a NAT gateway.
data "aws_ami" "node" {
  most_recent = true
  owners      = ["099720109477"] # Canonical
  filter {
    name   = "name"
    values = ["ubuntu/images/hvm-ssd-gp3/ubuntu-noble-24.04-amd64-server-*"]
  }
  filter {
    name   = "state"
    values = ["available"]
  }
  filter {
    name   = "architecture"
    values = ["x86_64"]
  }
}

resource "aws_vpc" "node" {
  cidr_block           = "10.93.0.0/27"
  enable_dns_support   = true
  enable_dns_hostnames = true
  tags                 = { Name = "${local.name}-node" }
}

resource "aws_subnet" "node" {
  vpc_id            = aws_vpc.node.id
  availability_zone = data.aws_availability_zones.available.names[0]
  cidr_block        = "10.93.0.0/28"
  tags              = { Name = "${local.name}-node" }
}

resource "aws_internet_gateway" "node" {
  vpc_id = aws_vpc.node.id
  tags   = { Name = "${local.name}-node" }
}

resource "aws_route_table" "node" {
  vpc_id = aws_vpc.node.id
  route {
    cidr_block = "0.0.0.0/0"
    gateway_id = aws_internet_gateway.node.id
  }
  tags = { Name = "${local.name}-node" }
}

resource "aws_route_table_association" "node" {
  subnet_id      = aws_subnet.node.id
  route_table_id = aws_route_table.node.id
}

resource "aws_security_group" "node" {
  name        = "${local.name}-node"
  description = "Public egress and private K3s mesh communication among stack nodes"
  vpc_id      = aws_vpc.node.id
  ingress {
    description = "Kubelet metrics between cluster nodes"
    self        = true
    from_port   = 10250
    to_port     = 10250
    protocol    = "tcp"
  }
  egress {
    description = "Kubelet metrics between cluster nodes"
    self        = true
    from_port   = 10250
    to_port     = 10250
    protocol    = "tcp"
  }
  ingress {
    description = "Flannel VXLAN between cluster nodes"
    self        = true
    from_port   = 8472
    to_port     = 8472
    protocol    = "udp"
  }
  egress {
    description = "Flannel VXLAN between cluster nodes"
    self        = true
    from_port   = 8472
    to_port     = 8472
    protocol    = "udp"
  }
  egress {
    description = "Signed Ubuntu package repositories"
    from_port   = 80
    to_port     = 80
    protocol    = "tcp"
    cidr_blocks = ["0.0.0.0/0"]
  }
  egress {
    description = "AWS services, K3s release, container images and portfolio API"
    from_port   = 443
    to_port     = 443
    protocol    = "tcp"
    cidr_blocks = ["0.0.0.0/0"]
  }
  tags = { Name = "${local.name}-node" }
}

resource "aws_iam_role" "node" {
  name = "${local.name}-node"
  assume_role_policy = jsonencode({
    Version   = "2012-10-17"
    Statement = [{ Effect = "Allow", Principal = { Service = "ec2.amazonaws.com" }, Action = "sts:AssumeRole" }]
  })
}

# Keep supervisor access directional: workers may initiate TCP 6443 only to
# an interface carrying the control-plane security group in this VPC.
resource "aws_security_group" "worker_api" {
  name        = "${local.name}-worker-api"
  description = "Private K3s agent join"
  vpc_id      = aws_vpc.node.id
}
resource "aws_security_group" "control_api" {
  name        = "${local.name}-control-api"
  description = "Private K3s control plane"
  vpc_id      = aws_vpc.node.id
}
resource "aws_vpc_security_group_egress_rule" "worker_join" {
  security_group_id            = aws_security_group.worker_api.id
  referenced_security_group_id = aws_security_group.control_api.id
  ip_protocol                  = "tcp"
  from_port                    = 6443
  to_port                      = 6443
}
resource "aws_vpc_security_group_ingress_rule" "worker_join" {
  security_group_id            = aws_security_group.control_api.id
  referenced_security_group_id = aws_security_group.worker_api.id
  ip_protocol                  = "tcp"
  from_port                    = 6443
  to_port                      = 6443
}

# The server replaces the sentinel with the CA-pinned agent credential. It is
# deliberately distinct from the server bootstrap token and dashboard token.
resource "aws_ssm_parameter" "worker_join" {
  name  = "${local.prefix}/k3s-agent"
  type  = "SecureString"
  value = "pending"
  lifecycle { ignore_changes = [value] }
}

resource "aws_ssm_parameter" "worker_roster" {
  name  = local.worker_roster
  type  = "String"
  value = jsonencode(aws_instance.worker[*].id)
}

resource "aws_iam_role_policy" "node" {
  name = "read-dashboard-publisher-token"
  role = aws_iam_role.node.id
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect   = "Allow"
      Action   = "ssm:GetParameter"
      Resource = [aws_ssm_parameter.keys["cluster"].arn, local.worker_roster_arn]
      }, {
      Effect   = "Allow"
      Action   = "ssm:PutParameter"
      Resource = aws_ssm_parameter.worker_join.arn
    }]
  })
}

resource "aws_iam_instance_profile" "node" {
  name = "${local.name}-node"
  role = aws_iam_role.node.name
}

resource "aws_instance" "node" {
  ami                         = data.aws_ami.node.id
  instance_type               = "t3.medium"
  subnet_id                   = aws_subnet.node.id
  private_ip                  = local.control_address
  vpc_security_group_ids      = [aws_security_group.node.id, aws_security_group.control_api.id]
  associate_public_ip_address = true
  iam_instance_profile        = aws_iam_instance_profile.node.name
  monitoring                  = false
  credit_specification { cpu_credits = "standard" }
  metadata_options {
    http_endpoint               = "enabled"
    http_tokens                 = "required"
    http_put_response_hop_limit = 1
    instance_metadata_tags      = "disabled"
  }
  root_block_device {
    volume_type           = "gp3"
    volume_size           = 20
    encrypted             = true
    delete_on_termination = true
  }
  user_data_base64            = local.control_user_data
  user_data_replace_on_change = true
  tags                        = { Name = "${local.name}-k3s" }
  lifecycle {
    precondition {
      condition     = floor(length(trim(local.control_user_data, "=")) * 3 / 4) <= 16384
      error_message = "The compressed Kubernetes bootstrap exceeds EC2's 16 KiB user-data limit."
    }
    precondition {
      condition     = var.region == "us-east-1"
      error_message = "The studio's EC2 node is defined for us-east-1."
    }
  }
  depends_on = [
    aws_route_table_association.node, aws_iam_role_policy.node,
    aws_apigatewayv2_stage.live, aws_apigatewayv2_route.all,
    aws_lambda_permission.http, terraform_data.initialize
  ]
}

output "cluster_instance_id" {
  description = "K3s control-plane EC2 instance"
  value       = aws_instance.node.id
}

resource "aws_iam_role" "worker" {
  name               = "${local.name}-worker"
  assume_role_policy = aws_iam_role.node.assume_role_policy
}
resource "aws_iam_role_policy" "worker" {
  name = "read-agent-join-token"
  role = aws_iam_role.worker.id
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect = "Allow", Action = "ssm:GetParameter", Resource = aws_ssm_parameter.worker_join.arn
    }]
  })
}
resource "aws_iam_instance_profile" "worker" {
  name = "${local.name}-worker"
  role = aws_iam_role.worker.name
}

resource "aws_instance" "worker" {
  count                       = var.worker_count
  ami                         = data.aws_ami.node.id
  instance_type               = "t3.medium"
  subnet_id                   = aws_subnet.node.id
  private_ip                  = cidrhost(aws_subnet.node.cidr_block, 5 + count.index)
  vpc_security_group_ids      = [aws_security_group.node.id, aws_security_group.worker_api.id]
  associate_public_ip_address = true
  iam_instance_profile        = aws_iam_instance_profile.worker.name
  monitoring                  = false
  credit_specification { cpu_credits = "standard" }
  metadata_options {
    http_endpoint               = "enabled"
    http_tokens                 = "required"
    http_put_response_hop_limit = 1
    instance_metadata_tags      = "disabled"
  }
  root_block_device {
    volume_type           = "gp3"
    volume_size           = 20
    encrypted             = true
    delete_on_termination = true
  }
  user_data_base64 = base64gzip(templatefile("${path.module}/worker.sh.tftpl", {
    region         = var.region
    common_runtime = file("${path.module}/k3s-runtime.sh")
    join_name      = aws_ssm_parameter.worker_join.name
    control_id     = aws_instance.node.id
    control_ip     = local.control_address
    worker_ip      = cidrhost(aws_subnet.node.cidr_block, 5 + count.index)
    worker_slot    = count.index + 1
  }))
  user_data_replace_on_change = true
  tags                        = { Name = "${local.name}-worker-${count.index + 1}" }
  depends_on = [
    aws_iam_role_policy.worker, aws_vpc_security_group_egress_rule.worker_join,
    aws_vpc_security_group_ingress_rule.worker_join
  ]
}

output "cluster_worker_ids" {
  description = "Optional K3s agent EC2 instance IDs"
  value       = aws_instance.worker[*].id
}
