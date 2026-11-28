resource "aws_apigatewayv2_api" "studio" {
  name          = var.stack
  protocol_type = "HTTP"
}
resource "aws_apigatewayv2_stage" "live" {
  api_id      = aws_apigatewayv2_api.studio.id
  name        = "$default"
  auto_deploy = true
  default_route_settings {
    throttling_burst_limit = 80
    throttling_rate_limit  = 40
  }
}
resource "aws_cloudwatch_log_group" "functions" {
  for_each          = local.function_names
  name              = "/aws/lambda/${each.value}"
  retention_in_days = 7
}
resource "aws_iam_role" "functions" {
  for_each           = local.function_names
  name               = "${each.value}-run"
  assume_role_policy = jsonencode({ Version = "2012-10-17", Statement = [{ Effect = "Allow", Principal = { Service = "lambda.amazonaws.com" }, Action = "sts:AssumeRole" }] })
}
resource "aws_iam_role_policy" "logs" {
  for_each = local.function_names
  role     = aws_iam_role.functions[each.key].id
  policy   = jsonencode({ Version = "2012-10-17", Statement = [{ Effect = "Allow", Action = ["logs:CreateLogStream", "logs:PutLogEvents"], Resource = "${aws_cloudwatch_log_group.functions[each.key].arn}:*" }] })
}
resource "aws_iam_role_policy" "app" {
  role = aws_iam_role.functions["app"].id
  policy = jsonencode({ Version = "2012-10-17", Statement = [
    { Effect = "Allow", Action = ["rds-data:ExecuteStatement", "rds-data:BeginTransaction", "rds-data:CommitTransaction", "rds-data:RollbackTransaction"], Resource = aws_rds_cluster.studio.arn },
    { Effect = "Allow", Action = "secretsmanager:GetSecretValue", Resource = aws_rds_cluster.studio.master_user_secret[0].secret_arn },
    { Effect = "Allow", Action = "ssm:GetParameters", Resource = concat([for p in aws_ssm_parameter.keys : p.arn], [for p in aws_ssm_parameter.payments : p.arn]) },
    { Effect = "Allow", Action = "lambda:InvokeFunction", Resource = "${local.base_arn}:lambda:${var.region}:${data.aws_caller_identity.here.account_id}:function:${local.function_names.mail}" }
  ] })
}
resource "aws_iam_role_policy" "mail" {
  role = aws_iam_role.functions["mail"].id
  policy = jsonencode({ Version = "2012-10-17", Statement = concat([
    { Effect = "Allow", Action = "lambda:InvokeFunction", Resource = "${local.base_arn}:lambda:${var.region}:${data.aws_caller_identity.here.account_id}:function:${local.function_names.app}" }
  ], var.sender_email == "" ? [] : [{ Effect = "Allow", Action = ["ses:SendEmail", "ses:SendRawEmail"], Resource = ["${local.base_arn}:ses:${var.region}:${data.aws_caller_identity.here.account_id}:identity/${var.sender_email}", "${local.base_arn}:ses:${var.region}:${data.aws_caller_identity.here.account_id}:identity/${split("@", var.sender_email)[1]}"], Condition = { StringEquals = { "ses:FromAddress" = var.sender_email } } }]) })
}
resource "aws_iam_role_policy" "report" {
  role   = aws_iam_role.functions["report"].id
  policy = jsonencode({ Version = "2012-10-17", Statement = [{ Effect = "Allow", Action = "ssm:GetParameter", Resource = aws_ssm_parameter.keys["report"].arn }] })
}
resource "aws_ses_email_identity" "sender" {
  count = var.create_sender_identity && var.sender_email != "" ? 1 : 0
  email = var.sender_email
}
resource "aws_lambda_function" "web" {
  function_name    = local.function_names.app
  role             = aws_iam_role.functions["app"].arn
  runtime          = "nodejs24.x"
  handler          = "aws-entry.handler"
  filename         = "${local.artifact_dir}/web.zip"
  source_code_hash = try(filebase64sha256("${local.artifact_dir}/web.zip"), null)
  timeout          = 90
  memory_size      = 512
  environment {
    variables = { CLUSTER_ARN = aws_rds_cluster.studio.arn, DB_SECRET_ARN = aws_rds_cluster.studio.master_user_secret[0].secret_arn, PARAM_PREFIX = local.prefix, PUBLIC_URL = aws_apigatewayv2_api.studio.api_endpoint, MAIL_FUNCTION = local.function_names.mail, MAIL_ENABLED = tostring(var.sender_email != "") }
  }
  depends_on = [aws_rds_cluster_instance.writer, aws_iam_role_policy.app, aws_iam_role_policy.logs]
}
resource "aws_lambda_function" "mail" {
  function_name    = local.function_names.mail
  role             = aws_iam_role.functions["mail"].arn
  runtime          = "python3.13"
  handler          = "mailer.handler"
  filename         = "${local.artifact_dir}/mail.zip"
  source_code_hash = try(filebase64sha256("${local.artifact_dir}/mail.zip"), null)
  timeout          = 120
  memory_size      = 128
  environment {
    variables = { APP_FUNCTION = local.function_names.app, SENDER = var.sender_email, PUBLIC_URL = aws_apigatewayv2_api.studio.api_endpoint }
  }
  depends_on = [aws_iam_role_policy.mail, aws_iam_role_policy.logs]
}
resource "aws_lambda_function" "report" {
  function_name    = local.function_names.report
  role             = aws_iam_role.functions["report"].arn
  runtime          = "python3.13"
  handler          = "report.handler"
  filename         = "${local.artifact_dir}/report.zip"
  source_code_hash = try(filebase64sha256("${local.artifact_dir}/report.zip"), null)
  timeout          = 90
  memory_size      = 128
  environment {
    variables = { STUDIO_URL = aws_apigatewayv2_api.studio.api_endpoint, TOKEN_PARAMETER = aws_ssm_parameter.keys["report"].name }
  }
  depends_on = [aws_iam_role_policy.report, aws_iam_role_policy.logs]
}
resource "aws_apigatewayv2_integration" "web" {
  api_id                 = aws_apigatewayv2_api.studio.id
  integration_type       = "AWS_PROXY"
  integration_uri        = aws_lambda_function.web.invoke_arn
  payload_format_version = "2.0"
  timeout_milliseconds   = 30000
}
resource "aws_apigatewayv2_route" "all" {
  api_id    = aws_apigatewayv2_api.studio.id
  route_key = "$default"
  target    = "integrations/${aws_apigatewayv2_integration.web.id}"
}
resource "aws_lambda_permission" "http" {
  action        = "lambda:InvokeFunction"
  function_name = aws_lambda_function.web.function_name
  principal     = "apigateway.amazonaws.com"
  source_arn    = "${aws_apigatewayv2_api.studio.execution_arn}/*"
}
resource "aws_iam_role" "clock" {
  name               = "${var.stack}-clock"
  assume_role_policy = jsonencode({ Version = "2012-10-17", Statement = [{ Effect = "Allow", Principal = { Service = "scheduler.amazonaws.com" }, Action = "sts:AssumeRole", Condition = { StringEquals = { "aws:SourceAccount" = data.aws_caller_identity.here.account_id } } }] })
}
resource "aws_iam_role_policy" "clock" {
  role   = aws_iam_role.clock.id
  policy = jsonencode({ Version = "2012-10-17", Statement = [{ Effect = "Allow", Action = "lambda:InvokeFunction", Resource = [aws_lambda_function.mail.arn, aws_lambda_function.report.arn] }] })
}
resource "aws_scheduler_schedule" "jobs" {
  for_each                     = { report = "cron(10 0 * * ? *)", mail = var.reminder_schedule }
  name                         = "${var.stack}-${each.key}"
  schedule_expression          = each.value
  schedule_expression_timezone = "UTC"
  state                        = each.key == "mail" && var.sender_email == "" ? "DISABLED" : "ENABLED"
  flexible_time_window { mode = "OFF" }
  target {
    arn      = each.key == "mail" ? aws_lambda_function.mail.arn : aws_lambda_function.report.arn
    role_arn = aws_iam_role.clock.arn
    input    = jsonencode({ scheduledTime = "<aws.scheduler.scheduled-time>" })
    retry_policy {
      maximum_event_age_in_seconds = 3600
      maximum_retry_attempts       = 2
    }
  }
  depends_on = [aws_iam_role_policy.clock, terraform_data.initialize]
}
resource "terraform_data" "initialize" {
  triggers_replace = [aws_lambda_function.web.source_code_hash, aws_rds_cluster.studio.cluster_resource_id]
  provisioner "local-exec" {
    command     = "python3 ../../scripts/init_database.py"
    environment = { STUDIO_FUNCTION = aws_lambda_function.web.function_name, AWS_REGION = var.region }
  }
}
output "site_url" { value = aws_apigatewayv2_api.studio.api_endpoint }
output "web_function" { value = aws_lambda_function.web.function_name }
output "calendar_url" { value = "${aws_apigatewayv2_api.studio.api_endpoint}/reservations" }
output "owner_parameter" { value = aws_ssm_parameter.keys["owner"].name }

