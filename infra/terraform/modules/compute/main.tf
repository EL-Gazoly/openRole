variable "name" {
  type = string
}

variable "subnet_id" {
  type = string
}

variable "security_group_id" {
  type = string
}

variable "instance_type" {
  type    = string
  default = "t3.small"
}

variable "ami_id" {
  type        = string
  description = "Debian or Ubuntu LTS image. Looked up by the caller so this module stays offline-friendly."
}

variable "tags" {
  type = map(string)
}

resource "aws_instance" "k3s" {
  ami                    = var.ami_id
  instance_type          = var.instance_type
  subnet_id              = var.subnet_id
  vpc_security_group_ids = [var.security_group_id]
  tags                   = merge(var.tags, { Name = "${var.name}-k3s" })

  user_data = templatefile("${path.module}/cloud-init.sh.tftpl", { cluster_name = var.name })

  metadata_options {
    http_tokens = "required"
  }

  root_block_device {
    volume_size = 30
    encrypted   = true
  }
}

resource "aws_eip" "k3s" {
  instance = aws_instance.k3s.id
  domain   = "vpc"
  tags     = var.tags
}

output "instance_id" {
  value = aws_instance.k3s.id
}

output "public_ip" {
  value = aws_eip.k3s.public_ip
}
