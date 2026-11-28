terraform {
  backend "local" {}
  required_version = ">= 1.5"
  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "~> 5.0"
    }
    archive = {
      source  = "hashicorp/archive"
      version = "~> 2.4"
    }
  }
}
variable "region" {
  type    = string
  default = "us-east-1"
  validation {
    condition     = var.region == "us-east-1"
    error_message = "Deploy this studio in us-east-1 (N. Virginia)."
  }
}
variable "studio_url" {
  type = string
  validation {
    condition     = can(regex("^https://[a-zA-Z0-9.-]+/?$", var.studio_url))
    error_message = "Use the HTTPS origin of the portfolio."
  }
}
variable "token_parameter" {
  type    = string
  default = "/liz-studio/report-token"
}
provider "aws" { region = var.region }
data "aws_caller_identity" "current" {}
data "aws_partition" "current" {}
locals {
  name    = "liz-studio-daily-report"
  arn     = "arn:${data.aws_partition.current.partition}"
  account = data.aws_caller_identity.current.account_id
}
data "archive_file" "code" {
  type        = "zip"
  source_file = "${path.module}/../../../application/lambdas/report/report.py"
  output_path = "${path.module}/report.zip"
}
resource "aws_cloudwatch_log_group" "function" {
  name              = "/aws/lambda/${local.name}"
  retention_in_days = 7
}
resource "aws_iam_role" "function" {
  name               = "${local.name}-run"
  assume_role_policy = jsonencode({ Version = "2012-10-17", Statement = [{ Effect = "Allow", Action = "sts:AssumeRole", Principal = { Service = "lambda.amazonaws.com" } }] })
}
resource "aws_iam_role_policy" "function" {
  role = aws_iam_role.function.id
  policy = jsonencode({ Version = "2012-10-17", Statement = [
    { Effect = "Allow", Action = ["logs:CreateLogStream", "logs:PutLogEvents"], Resource = "${aws_cloudwatch_log_group.function.arn}:*" },
    { Effect = "Allow", Action = "ssm:GetParameter", Resource = "${local.arn}:ssm:${var.region}:${local.account}:parameter${var.token_parameter}" }
  ] })
}
resource "aws_lambda_function" "report" {
  function_name    = local.name
  role             = aws_iam_role.function.arn
  runtime          = "python3.13"
  handler          = "report.handler"
  filename         = data.archive_file.code.output_path
  source_code_hash = data.archive_file.code.output_base64sha256
  memory_size      = 128
  timeout          = 45
  environment {
    variables = { STUDIO_URL = var.studio_url, TOKEN_PARAMETER = var.token_parameter }
  }
  depends_on = [aws_iam_role_policy.function]
}
resource "aws_iam_role" "scheduler" {
  name               = "${local.name}-schedule"
  assume_role_policy = jsonencode({ Version = "2012-10-17", Statement = [{ Effect = "Allow", Action = "sts:AssumeRole", Principal = { Service = "scheduler.amazonaws.com" }, Condition = { StringEquals = { "aws:SourceAccount" = local.account } } }] })
}
resource "aws_iam_role_policy" "invoke" {
  role   = aws_iam_role.scheduler.id
  policy = jsonencode({ Version = "2012-10-17", Statement = [{ Effect = "Allow", Action = "lambda:InvokeFunction", Resource = aws_lambda_function.report.arn }] })
}
resource "aws_scheduler_schedule" "daily" {
  name                         = local.name
  schedule_expression          = "cron(10 0 * * ? *)"
  schedule_expression_timezone = "UTC"
  flexible_time_window { mode = "OFF" }
  target {
    arn      = aws_lambda_function.report.arn
    role_arn = aws_iam_role.scheduler.arn
    input    = jsonencode({ scheduledTime = "<aws.scheduler.scheduled-time>" })
    retry_policy {
      maximum_event_age_in_seconds = 3600
      maximum_retry_attempts       = 2
    }
  }
  depends_on = [aws_iam_role_policy.invoke]
}

