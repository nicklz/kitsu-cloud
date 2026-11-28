resource "aws_vpc" "studio" {
  cidr_block           = "10.81.0.0/24"
  enable_dns_support   = true
  enable_dns_hostnames = true
  tags                 = { Name = var.stack }
}
resource "aws_subnet" "db" {
  count                   = 2
  vpc_id                  = aws_vpc.studio.id
  cidr_block              = cidrsubnet(aws_vpc.studio.cidr_block, 1, count.index)
  availability_zone       = data.aws_availability_zones.available.names[count.index]
  map_public_ip_on_launch = false
}
resource "aws_security_group" "isolated" {
  name_prefix = "${var.stack}-db-"
  description = "Private Aurora cluster accessible through the authenticated RDS Data API"
  vpc_id      = aws_vpc.studio.id
}
resource "aws_db_subnet_group" "studio" {
  name       = var.stack
  subnet_ids = aws_subnet.db[*].id
}
resource "aws_rds_cluster" "studio" {
  cluster_identifier          = var.stack
  engine                      = "aurora-postgresql"
  engine_version              = var.engine_version
  database_name               = "studio"
  master_username             = "studio_app"
  manage_master_user_password = true
  storage_encrypted           = true
  enable_http_endpoint        = true
  db_subnet_group_name        = aws_db_subnet_group.studio.name
  vpc_security_group_ids      = [aws_security_group.isolated.id]
  backup_retention_period     = 1
  deletion_protection         = false
  skip_final_snapshot         = true
  delete_automated_backups    = true
  serverlessv2_scaling_configuration {
    min_capacity             = 0
    max_capacity             = 2
    seconds_until_auto_pause = 300
  }
}
resource "aws_rds_cluster_instance" "writer" {
  identifier           = "${var.stack}-writer"
  cluster_identifier   = aws_rds_cluster.studio.id
  engine               = aws_rds_cluster.studio.engine
  engine_version       = aws_rds_cluster.studio.engine_version
  instance_class       = "db.serverless"
  publicly_accessible  = false
  db_subnet_group_name = aws_db_subnet_group.studio.name
}
resource "random_password" "keys" {
  for_each = toset(["owner", "mailer", "cluster", "report"])
  length   = 52
  special  = false
}
resource "aws_ssm_parameter" "keys" {
  for_each = random_password.keys
  name     = "${local.prefix}/${each.key}"
  type     = "SecureString"
  value    = each.value.result
}


# Operators set the optional payment credentials after deployment. Terraform owns their lifetime.
resource "aws_ssm_parameter" "payments" {
  for_each = toset(["stripe-secret", "stripe-webhook"])
  name     = "${local.prefix}/${each.key}"
  type     = "SecureString"
  value    = "unconfigured"
  lifecycle { ignore_changes = [value] }
}
