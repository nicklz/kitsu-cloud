.DEFAULT_GOAL := help
.NOTPARALLEL:
SHELL := /bin/bash
export AWS_PAGER :=
commands := help guide local-key login install up plan down reset seed status links kube-dashboard owner-key verify-email test-email deposits doctor test build dev clean up-configure down-configure
.PHONY: $(commands) configure

# "make up configure" must execute exactly one interactive deployment, even with -j.
ifneq ($(filter configure,$(MAKECMDGOALS)),)
ifneq ($(words $(MAKECMDGOALS)),2)
$(error Use make up configure or make down configure)
endif
ifeq ($(filter up down,$(MAKECMDGOALS)),)
$(error Pair configure with up or down)
endif
configure: ;
up down:
	@bash install.sh $@-configure
else
configure:
	@echo 'Use make up configure or make down configure.' >&2; exit 2
endif

$(filter-out $(if $(filter configure,$(MAKECMDGOALS)),up down),$(commands)):
	@bash install.sh $@
