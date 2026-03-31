# Backlog

Parking lot for future work, ideas, and experiments. Items here are not committed to — they're candidates for future sessions.

## Phase 1: Foundation (Current)

- [ ] Oracle Cloud account setup: bucket creation, IAM policies, credential management
- [ ] Basic image conversion pipeline: download → unzip → qcow2
- [ ] OCI CLI wrapper scripts for image upload + import
- [ ] GitHub Actions workflow for automated builds on new RouterOS versions
- [ ] `.env.example` with all required Oracle credential variables
- [ ] Integration test: upload qcow2 → import as custom image → verify image state
- [ ] End-user deploy script: bring up CHR on Oracle Cloud with minimal manual steps

## Phase 2: Automation & Publishing

- [ ] GitHub Releases: publish QCOW2 per RouterOS version (all 4 channels)
- [ ] Oracle bucket: auto-publish on new RouterOS versions
- [ ] Version detection: monitor MikroTik download server for new releases (like mikropkl auto.yaml)
- [ ] Pico CSS docs site on GitHub Pages with image download links
- [ ] Cross-tenancy bucket access: investigate PARs (pre-authenticated requests) for public image sharing

## Phase 3: Custom Images

- [ ] Larger disk images (beyond 128 MiB default) for /container support
- [ ] Extra partition for container storage (pre-formatted, ready to use)
- [ ] Pre-configured images with device-mode enabled
- [ ] RouterOS first-boot scripting (since cloud-init doesn't exist)
- [ ] Oracle Cloud metadata integration (instance metadata → RouterOS config)

## Phase 4: Multi-Cloud

- [ ] Other ARM64 cloud providers (Hetzner, AWS Graviton, etc.)
- [ ] Platform-specific image tweaks (different hypervisor requirements)
- [ ] Unified CLI: `chr-armed deploy --provider oracle|aws|hetzner`

## Ideas & Experiments

- Oracle Cloud VCN/subnet auto-configuration for RouterOS routing use cases
- QEMU local testing harness (boot qcow2 locally before uploading to cloud)
- RouterOS license automation (trial activation via REST API post-boot)
- Monitoring: health check endpoint for deployed CHR instances
- Investigate Oracle Cloud "always free" tier constraints and gotchas
- OCI SDK Bun compatibility testing (vs. raw REST API with request signing)
