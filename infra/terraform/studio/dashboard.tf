# The existing Ubuntu EC2 image includes the SSM agent. Add session access to
# the control node in place. No change to user data or inbound security rules.
resource "aws_iam_role_policy" "dashboard_session" {
  name = "studio-dashboard-session"
  role = aws_iam_role.node.id
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect = "Allow"
      Action = [
        "ssm:UpdateInstanceInformation", "ssmmessages:CreateControlChannel",
        "ssmmessages:CreateDataChannel", "ssmmessages:OpenControlChannel",
        "ssmmessages:OpenDataChannel"
      ]
      Resource = "*"
    }]
  })
}

# Session output goes to the operator's terminal. The document contains only
# public manifests and a fixed command. Kubernetes issues a fresh token on use.
resource "aws_ssm_document" "dashboard" {
  name            = "${var.stack}-dashboard"
  document_type   = "Session"
  document_format = "JSON"
  content = jsonencode({
    schemaVersion = "1.0"
    description   = "Prepare Headlamp on the studio cluster and issue a one-hour viewer token"
    sessionType   = "InteractiveCommands"
    properties = {
      linux = {
        runAsElevated = true
        commands      = <<-SH
          set -eu
          k=/usr/local/bin/k3s
          echo 'Preparing the private Kubernetes dashboard...'
          echo '${filebase64("${path.module}/../../kubernetes/headlamp.yaml")}' | base64 -d | "$k" kubectl apply -f -
          "$k" kubectl -n studio-dashboard rollout status deployment/headlamp --timeout=180s
          echo 'Copy the one-hour viewer token below into Headlamp:'
          "$k" kubectl -n studio-dashboard create token viewer --duration=1h
        SH
      }
    }
  })
}

output "dashboard_host" { value = aws_instance.node.private_ip }

output "console_resources" {
  value = {
    api       = aws_apigatewayv2_api.studio.id
    zone      = aws_instance.node.availability_zone
    database  = aws_rds_cluster.studio.cluster_identifier
    db_user   = aws_rds_cluster.studio.master_username
    db_secret = aws_rds_cluster.studio.master_user_secret[0].secret_arn
    node_vpc  = aws_vpc.node.id
    functions = local.function_names
    schedules = { for key, job in aws_scheduler_schedule.jobs : key => job.name }
  }
}
