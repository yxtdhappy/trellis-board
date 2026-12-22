NODE ?= node
YARN ?= $(NODE) .yarn/releases/yarn-3.5.0.cjs
OUTPUTS_DIR ?= outputs

.PHONY: all install desktop-ui desktop portable outputs build test test-rust clean help

.NOTPARALLEL:

all: install build

build: desktop-ui desktop portable outputs

install:
	$(YARN) install --immutable

desktop-ui:
	$(NODE) scripts/build.mjs --target=desktop-ui

desktop:
	$(NODE) scripts/build.mjs --target=desktop --skip-ui

portable:
	$(NODE) scripts/build.mjs --target=portable

outputs:
	$(NODE) scripts/export-client-outputs.mjs --output-dir="$(OUTPUTS_DIR)"

test: test-rust

test-rust:
	$(NODE) scripts/test.mjs --scope=rust

clean:
	$(NODE) scripts/export-client-outputs.mjs --clean --output-dir="$(OUTPUTS_DIR)"

help:
	@echo Available targets:
	@echo - make: Install deps, build Windows client, package zip, export to $(OUTPUTS_DIR)
	@echo - make build: Build Windows client, package zip, and export to $(OUTPUTS_DIR)
	@echo - make install: Run yarn install --immutable
	@echo - make desktop-ui: Build desktop UI shell
	@echo - make desktop: Build Tauri Windows client binary
	@echo - make portable: Package portable zip, sha256, and latest.json
	@echo - make outputs: Verify and export latest.json, zip, and sha256 to $(OUTPUTS_DIR)
	@echo - make test-rust: Run desktop Rust unit tests
	@echo - make test: Alias for test-rust
	@echo - make clean: Remove $(OUTPUTS_DIR)
