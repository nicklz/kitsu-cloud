.DEFAULT_GOAL := help
.NOTPARALLEL:
SHELL := /bin/bash
export AWS_PAGER :=
.PHONY: help guide local-key install up plan down reset seed status owner-key verify-email test-email deposits doctor test build dev clean
help guide local-key install up plan down reset seed status owner-key verify-email test-email deposits doctor test build dev clean:
	@bash install.sh $@

