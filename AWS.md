# AWS Setup Guide for chr-armed

> Complete reference for deploying MikroTik RouterOS CHR on Amazon Web Services (EC2).
> For the quick path, see [README.md](README.md).

## Table of Contents

- [Account Setup](#account-setup)
- [AWS CLI Installation](#aws-cli-installation)
- [Credential Configuration](#credential-configuration)
- [Architecture: ARM64 vs x86](#architecture-arm64-vs-x86)
- [One-Time AWS Setup](#one-time-aws-setup)
- [Step-by-Step Deployment](#step-by-step-deployment)
- [How Provisioning Works](#how-provisioning-works)
- [Security Model](#security-model)
- [Instance Types and Cost](#instance-types-and-cost)
- [Known Gotchas](#known-gotchas)
- [What We Haven't Tested Yet](#what-we-havent-tested-yet)
- [References](#references)

## Account Setup

### Create an AWS Account

1. Go to [aws.amazon.com](https://aws.amazon.com/) and create an account
2. Sign in to the [AWS Console](https://console.aws.amazon.com/)
3. Create an IAM user for programmatic access (don't use root credentials)

### Create an IAM User

1. Go to **IAM** → **Users** → **Create user**
2. Name it (e.g., `chr-armed` or your username)
3. Attach policies:
   - `AmazonEC2FullAccess` — for instances, images, security groups
   - `AmazonS3FullAccess` — for image upload
   - `IAMFullAccess` — for vmimport role creation (optional, can be done by root)
4. Create an **access key** (CLI type) and save the CSV

> [!NOTE]
> If you skip IAMFullAccess, the `setup-aws` command will print the JSON policies needed.
> An account admin can create the vmimport role manually.

### Region Selection

Unlike OCI, AWS doesn't lock you to a home region. You can deploy in any region.
Use `--region=<region>` to override the default.

**Recommended regions for ARM64 (t4g):**

| Region | Graviton | Notes |
|--------|----------|-------|
| `us-east-1` | ✅ | Default, largest region, best availability |
| `us-west-2` | ✅ | Oregon, good capacity |
| `eu-west-1` | ✅ | Ireland |
| `ap-northeast-1` | ✅ | Tokyo |

All t4g (Graviton2) regions support ARM64. Unlike OCI, capacity is rarely an issue.

## AWS CLI Installation

The `aws` CLI is only needed for initial credential setup. chr-armed uses the AWS SDK v3 directly.

### macOS

```bash
brew install awscli
```

### Linux

```bash
curl "https://awscli.amazonaws.com/awscli-exe-linux-x86_64.zip" -o "awscliv2.zip"
unzip awscliv2.zip && sudo ./aws/install
```

### Verify

```bash
aws --version
# aws-cli/2.x.x ...
```

## Credential Configuration

### Quick Setup

```bash
aws configure
# AWS Access Key ID: (from your access key CSV)
# AWS Secret Access Key: (from your access key CSV)
# Default region name: us-east-1
# Default output format: json
```

This creates `~/.aws/credentials` and `~/.aws/config`.

### Manual Setup

If you prefer, create the files directly:

**~/.aws/credentials**
```ini
[default]
aws_access_key_id = AKIA...
aws_secret_access_key = ...
```

**~/.aws/config**
```ini
[default]
region = us-east-1
output = json
```

### Verify Credentials

```bash
aws sts get-caller-identity
# Should show your account ID and IAM user ARN
```

## Architecture: ARM64 vs x86

| Aspect | ARM64 | x86 |
|--------|-------|-----|
| **Instance type** | `t4g.micro` (Graviton2) | `t3.micro` (Intel/AMD) |
| **Cost** | ~$0.0084/hr (~$6/mo) | Free tier: 750 hrs/mo for 12 months |
| **KVM** | ✅ Nitro (KVM-based) | ✅ Nitro (KVM-based) |
| **Serial console** | ✅ | ✅ |
| **CHR image format** | RAW | RAW |
| **Boot mode** | UEFI | Legacy BIOS |
| **AMI architecture** | `arm64` | `x86_64` |

Both architectures use Nitro instances (KVM hypervisor), which is exactly what RouterOS CHR needs.

> [!NOTE]
> AWS accepts RAW disk images directly — no `qemu-img` conversion needed!
> This is simpler than OCI, which requires QCOW2 format.

## One-Time AWS Setup

Before your first deployment, run:

```bash
chr-armed setup-aws --provider=aws
```

This does two things:

### 1. vmimport IAM Role

AWS VM Import requires a service role named `vmimport` trusted by `vmie.amazonaws.com`.
This role allows the import service to read from your S3 bucket and create EBS snapshots.

If your IAM user has `IAMFullAccess`, the command creates it automatically.
If not, it prints the trust policy and role policy JSON — give these to your account admin.

### 2. EC2 Serial Console Access

Enables serial console access at the account level. Required for RouterOS first-boot provisioning.

## Step-by-Step Deployment

### 1. Convert (Download CHR Image)

```bash
chr-armed convert stable --arch=arm64 --provider=aws
# Downloads RouterOS CHR and extracts to raw .img format
# No qemu-img needed for AWS!
```

### 2. Upload to S3

```bash
chr-armed upload stable --arch=arm64 --provider=aws
# Creates S3 bucket: chr-armed-images-{region}-default
# Uploads the raw .img file
```

### 3. Import as AMI

```bash
chr-armed import stable --arch=arm64 --provider=aws
# ImportSnapshot: S3 → EBS snapshot (takes 5-15 minutes)
# RegisterImage: Creates AMI with correct architecture + boot mode
# Output: ami-xxxxxxxxxxxxxxxxx
```

Save the AMI ID:
```bash
export CHR_AMI_ID=ami-xxxxxxxxxxxxxxxxx
```

### 4. Setup Network

```bash
chr-armed setup-network --provider=aws
# Uses default VPC (no network creation needed!)
# Creates security group: chr-armed-sg (locked down, egress only)
```

### 5. Launch Instance

```bash
chr-armed launch stable --arch=arm64 --provider=aws
# Launches t4g.micro in the locked-down security group
# Output: i-xxxxxxxxxxxxxxxxx
```

Save the instance ID:
```bash
export CHR_INSTANCE_ID=i-xxxxxxxxxxxxxxxxx
```

### 6. Provision (First-Boot Configuration)

```bash
chr-armed provision --ports=ssh,webfig --provider=aws
# Connects via EC2 serial console
# Sets up user, password, SSH key
# Opens requested ports in security group
```

### 7. Connect

```bash
chr-armed ssh --provider=aws
# SSH into the provisioned instance
```

## How Provisioning Works

The provisioning flow is identical to OCI — lock→boot→serial console→provision→open:

1. **Launch locked down** — Security group allows only egress (no public ingress)
2. **Connect via serial console** — EC2 Instance Connect pushes an ephemeral SSH key
3. **RouterOS first-boot** — Accept license, set admin password
4. **Create user** — New user with password + SSH key, disable admin
5. **Open ports** — Update security group with requested ingress rules

### EC2 Serial Console Details

- Works on all Nitro instances (t4g, t3 both qualify)
- SSH key pushed via `SendSerialConsoleSSHPublicKey` is **valid for 60 seconds only**
- Connection endpoint: `{instance-id}.port0@serial-console.ec2-instance-connect.{region}.aws`
- Same RouterOS prompt-detection approach as OCI (Login: → admin → Password: → license → change password)

## Security Model

Same security-first model as OCI:

1. **Locked at launch** — No inbound traffic allowed
2. **Provisioned via console** — Not over the network
3. **Ports opened after** — Only the explicitly requested ports
4. **admin disabled** — Default admin user is disabled after new user creation
5. **SSH key added** — Auto-detected from `~/.oci/oci_api_key.pem` or `~/.ssh/id_*`

### Port Presets

| Preset | Port | Protocol |
|--------|------|----------|
| `ssh` | 22 | TCP |
| `webfig` | 443 | TCP |
| `winbox` | 8291 | TCP |
| `api` | 8728 | TCP |

## Instance Types and Cost

### ARM64: t4g.micro

- 2 vCPU (Graviton2), 1 GB RAM
- ~$0.0084/hr ≈ $6.13/month
- AWS sometimes offers 750 free hours/month for t4g.micro (check current promotions)
- Nitro-based (KVM) — ideal for RouterOS CHR

### x86: t3.micro

- 2 vCPU (Intel), 1 GB RAM
- **Free tier:** 750 hours/month for first 12 months
- ~$0.0104/hr after free tier
- Nitro-based (KVM)

> [!TIP]
> For testing, x86 with t3.micro on the free tier is completely free for 12 months.
> ARM64 t4g.micro is ~$6/month but provides true ARM64 KVM for CHR testing.

## Known Gotchas

### vmimport Role Requires Root/Admin

The `vmimport` IAM role must be created by an account admin. Regular IAM users
with only EC2+S3 permissions can't create IAM roles. Run `setup-aws` to see the
exact JSON policies needed, then ask your admin to create the role.

### ImportSnapshot is Slow

The `import-snapshot` step can take 5–15 minutes. The CLI polls with a progress bar.
This is an AWS-side operation — nothing to optimize.

### ENA Support (Untested for CHR)

AWS Nitro instances use ENA (Elastic Network Adapter). RouterOS CHR is built for
virtio-net. Nitro's KVM hypervisor should present virtio-compatible interfaces,
but this hasn't been verified end-to-end yet. If networking doesn't work after
boot, this would be the likely cause.

### Serial Console Key Expiry

The SSH key pushed for serial console access expires after 60 seconds.
The CLI handles this automatically — it pushes the key and connects immediately.
If the connection fails, re-run `provision`.

### Boot Mode Matters

- ARM64 AMIs must be registered with `--boot-mode uefi`
- x86 AMIs use `--boot-mode legacy-bios`
- The CLI handles this automatically based on `--arch`

### No $200 Free Credits for CHR

Unlike OCI's Always Free tier, AWS doesn't have a permanent free ARM64 option.
The t3.micro free tier (x86) is excellent for testing but limited to 12 months.

## What We Haven't Tested Yet

- **ARM64 end-to-end on AWS** — Module code is written but not run through the full pipeline
- **ENA compatibility** — RouterOS CHR networking on Nitro/ENA
- **Large image sizes** — S3 multipart upload for images > 5 GB
- **Multiple instances** — Security group sharing across instances
- **Cross-region deployment** — Different regions with `--region` flag

## References

- [AWS VM Import/Export Guide](https://docs.aws.amazon.com/vm-import/latest/userguide/)
- [EC2 Serial Console](https://docs.aws.amazon.com/AWSEC2/latest/UserGuide/ec2-serial-console.html)
- [EC2 Instance Connect](https://docs.aws.amazon.com/AWSEC2/latest/UserGuide/ec2-instance-connect-methods.html)
- [Graviton Getting Started](https://github.com/aws/aws-graviton-getting-started)
- [MikroTik CHR on AWS](https://help.mikrotik.com/docs/spaces/ROS/pages/18350234/Cloud+Hosted+Router) (official docs)
- [AWS Free Tier](https://aws.amazon.com/free/)
