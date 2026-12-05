terraform {
  backend "local" {}
  required_version = ">= 1.6, < 2.0"
  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "~> 6.0"
    }
    random = {
      source  = "hashicorp/random"
      version = "~> 3.6"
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
variable "stack" {
  type    = string
  default = "liz-open-studio"
  validation {
    condition     = can(regex("^[a-z][a-z0-9-]{2,29}$", var.stack)) && !endswith(var.stack, "-") && !strcontains(var.stack, "--")
    error_message = "Use 3–30 lowercase letters, numbers and internal hyphens."
  }
}
variable "public_url" {
  type        = string
  default     = "https://kitsu-cloud.com"
  description = "Public origin used by the web and mail Lambdas."
}
variable "sender_email" {
  type    = string
  default = ""
  validation {
    condition     = var.sender_email == "" || can(regex("^[^ @<>]+@[^ @<>]+\\.[^ @<>]+$", var.sender_email))
    error_message = "Enter a sender email address or leave empty for booking without delivery."
  }
}
variable "create_sender_identity" {
  type    = bool
  default = false
}
variable "engine_version" {
  type        = string
  description = "A regional Aurora PostgreSQL 16.3+ engine release supporting Data API, serverless v2 and zero ACU."
}
variable "reminder_schedule" {
  type    = string
  default = "rate(15 minutes)"
}
variable "deployment_account_id" {
  type        = string
  default     = null
  description = "AWS account verified by the lifecycle command."
}
provider "aws" {
  region              = var.region
  allowed_account_ids = var.deployment_account_id == null ? null : [var.deployment_account_id]
  default_tags { tags = { Project = var.stack, ManagedBy = "Terraform" } }
}
data "aws_caller_identity" "here" {}
data "aws_partition" "here" {}
data "aws_availability_zones" "available" { state = "available" }
locals {
  name           = var.stack
  prefix         = "/${var.stack}"
  base_arn       = "arn:${data.aws_partition.here.partition}"
  artifact_dir   = "${path.module}/../../../dist/aws"
  function_names = { app = "${var.stack}-web", mail = "${var.stack}-notifications", report = "${var.stack}-health-report" }
}

