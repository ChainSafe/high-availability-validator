resource "aws_security_group" "load_balancer" {
  name_prefix = "${var.name}-nlb-"
  description = "Public TCP 443 passthrough; targets accept only this group"
  vpc_id      = module.network.vpc_id
}
resource "aws_vpc_security_group_ingress_rule" "tls" {
  security_group_id = aws_security_group.load_balancer.id
  cidr_ipv4         = "0.0.0.0/0"
  ip_protocol       = "tcp"
  from_port         = 443
  to_port           = 443
}
resource "aws_vpc_security_group_egress_rule" "targets" {
  security_group_id            = aws_security_group.load_balancer.id
  referenced_security_group_id = aws_security_group.signer.id
  ip_protocol                  = "tcp"
  from_port                    = 9000
  to_port                      = 9000
}
resource "aws_vpc_security_group_ingress_rule" "load_balancer" {
  security_group_id            = aws_security_group.signer.id
  referenced_security_group_id = aws_security_group.load_balancer.id
  ip_protocol                  = "tcp"
  from_port                    = 9000
  to_port                      = 9000
}
resource "aws_lb" "signer" {
  name                             = var.name
  load_balancer_type               = "network"
  internal                         = false
  subnets                          = [for subnet in module.network.subnets : subnet.id]
  security_groups                  = [aws_security_group.load_balancer.id]
  enable_cross_zone_load_balancing = true
  enable_deletion_protection       = false
}
resource "aws_lb_target_group" "signer" {
  name                 = var.name
  vpc_id               = module.network.vpc_id
  protocol             = "TCP"
  port                 = 9000
  target_type          = "instance"
  deregistration_delay = 30
  proxy_protocol_v2    = false
  health_check {
    protocol            = "HTTPS"
    port                = "traffic-port"
    path                = "/upcheck"
    matcher             = "200"
    interval            = 10
    healthy_threshold   = 2
    unhealthy_threshold = 2
  }
}
resource "aws_lb_target_group_attachment" "signer" {
  for_each         = module.host
  target_group_arn = aws_lb_target_group.signer.arn
  target_id        = each.value.instance_id
  port             = 9000
}
resource "aws_lb_listener" "signer" {
  load_balancer_arn = aws_lb.signer.arn
  port              = 443
  protocol          = "TCP"
  default_action {
    type             = "forward"
    target_group_arn = aws_lb_target_group.signer.arn
  }
}
