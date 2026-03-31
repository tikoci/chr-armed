# chr-armed — ARM64 CHR image builder for Oracle Cloud
#
# Primary orchestrator. GitHub Actions should call make targets, not raw commands.
# Bun scripts handle TypeScript logic; Make handles file dependencies and caching.

# --- Configuration (override via env or .env) ---
CHR_VERSION   ?= stable
OUTPUT_DIR    ?= Machines
CACHE_DIR     ?= .cache
BUCKET_NAME   ?= chr-images

# --- Derived ---
# Resolved at build time via versions.ts
VERSION_FILE  := $(OUTPUT_DIR)/.version

# --- Default target ---
.PHONY: all
all: convert

# --- Load .env if present ---
-include .env

# --- Version resolution ---
.PHONY: resolve-version
resolve-version:
	@bun run src/cli.ts version $(CHR_VERSION)

# --- Image conversion pipeline ---
.PHONY: convert
convert:
	@bun run src/cli.ts convert $(CHR_VERSION) --output $(OUTPUT_DIR) --cache $(CACHE_DIR)

# --- Oracle Cloud operations ---
.PHONY: upload
upload: convert
	@bun run src/cli.ts upload $(CHR_VERSION) --output $(OUTPUT_DIR)

.PHONY: import-image
import-image: upload
	@bun run src/cli.ts import $(CHR_VERSION) --output $(OUTPUT_DIR)

.PHONY: provision
provision: import-image
	@echo "Image imported. Use 'make launch' to create an instance."

.PHONY: launch
launch:
	@bun run src/cli.ts launch $(CHR_VERSION)

# --- Testing ---
.PHONY: test
test:
	bun test

.PHONY: test-integration
test-integration:
	bun test test/integration/

.PHONY: lint
lint:
	bun run lint

.PHONY: fmt
fmt:
	bun run fmt

.PHONY: check
check: lint test

# --- Cleanup ---
.PHONY: clean
clean:
	rm -rf $(OUTPUT_DIR)
	@echo "Cleaned $(OUTPUT_DIR) (cache preserved in $(CACHE_DIR))"

.PHONY: distclean
distclean: clean
	rm -rf $(CACHE_DIR)
	@echo "Cleaned cache"

# --- Help ---
.PHONY: help
help:
	@echo "chr-armed — ARM64 CHR image builder"
	@echo ""
	@echo "Targets:"
	@echo "  make                  Build qcow2 for CHR_VERSION (default: stable)"
	@echo "  make convert          Download + convert raw → qcow2"
	@echo "  make upload           Upload qcow2 to Oracle bucket"
	@echo "  make import-image     Import as OCI custom image"
	@echo "  make provision        Full pipeline: convert → upload → import"
	@echo "  make launch           Launch an Oracle instance from imported image"
	@echo "  make test             Run unit tests"
	@echo "  make test-integration Run integration tests (requires Oracle creds)"
	@echo "  make lint             Run Biome linter"
	@echo "  make check            Run lint + test"
	@echo "  make clean            Remove build artifacts (preserve cache)"
	@echo "  make distclean        Remove everything including cache"
	@echo ""
	@echo "Variables:"
	@echo "  CHR_VERSION=stable    RouterOS channel: stable|long-term|testing|development"
	@echo "  OUTPUT_DIR=Machines   Build output directory"
	@echo "  CACHE_DIR=.cache      Download cache directory"
	@echo "  BUCKET_NAME=chr-images Oracle bucket name"
