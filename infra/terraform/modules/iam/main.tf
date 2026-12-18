variable "name" {
  type = string
}

variable "registry_arns" {
  type = list(string)
}

variable "bucket_arns" {
  type = list(string)
}

variable "tags" {
  type = map(string)
}

data "aws_iam_policy_document" "ci" {
  statement {
    sid       = "EcrLogin"
    actions   = ["ecr:GetAuthorizationToken"]
    resources = ["*"]
  }

  statement {
    sid = "EcrPush"
    actions = [
      "ecr:BatchCheckLayerAvailability",
      "ecr:InitiateLayerUpload",
      "ecr:UploadLayerPart",
      "ecr:CompleteLayerUpload",
      "ecr:PutImage",
      "ecr:BatchGetImage",
    ]
    resources = var.registry_arns
  }

  statement {
    sid       = "ArtifactsReadWrite"
    actions   = ["s3:GetObject", "s3:PutObject", "s3:ListBucket"]
    resources = flatten([for a in var.bucket_arns : [a, "${a}/*"]])
  }
}

resource "aws_iam_policy" "ci" {
  name   = "${var.name}-ci"
  policy = data.aws_iam_policy_document.ci.json
  tags   = var.tags
}

resource "aws_iam_user" "ci" {
  name = "${var.name}-ci"
  tags = var.tags
}

resource "aws_iam_user_policy_attachment" "ci" {
  user       = aws_iam_user.ci.name
  policy_arn = aws_iam_policy.ci.arn
}

output "ci_user_name" {
  value = aws_iam_user.ci.name
}

output "ci_policy_arn" {
  value = aws_iam_policy.ci.arn
}
