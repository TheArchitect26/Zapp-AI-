#!/usr/bin/env bash
# Zapp AI — Hardware-aware Python virtual environment installer
# Inspects Python version, OS, CPU architecture, available RAM, disk, and GPU
# before installing pinned CPU-compatible packages. Never claims failed installs succeeded.
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
VENV_DIR="${ZAPP_PYTHON_VENV:-$ROOT_DIR/.venv}"
INSTALL_DEV="${INSTALL_PYTHON_DEV:-false}"
INSTALL_ML_CPU="${INSTALL_PYTHON_ML_CPU:-auto}" # auto | true | false

PYTHON_BIN="${PYTHON_BIN:-$(command -v python3 || true)}"
if [ -z "$PYTHON_BIN" ]; then
  echo "[python-setup] ERROR: python3 is not installed on this host." >&2
  exit 1
fi

PY_VER="$("$PYTHON_BIN" -c 'import sys; print(f"{sys.version_info.major}.{sys.version_info.minor}.{sys.version_info.micro}")')"
ARCH="$(uname -m)"
OS_NAME="$(uname -s)"
FREE_MEM_MB="$(awk '/MemAvailable/ {print int($2/1024)}' /proc/meminfo 2>/dev/null || echo 0)"
FREE_DISK_MB="$(df -Pm "$ROOT_DIR" 2>/dev/null | awk 'NR==2 {print $4}' || echo 0)"
HAS_GPU="false"
if command -v nvidia-smi >/dev/null 2>&1 && nvidia-smi -L >/dev/null 2>&1; then
  HAS_GPU="true"
fi

echo "[python-setup] Host: OS=$OS_NAME arch=$ARCH python=$PY_VER free_ram=${FREE_MEM_MB}MB free_disk=${FREE_DISK_MB}MB nvidia_gpu=$HAS_GPU"

if ! "$PYTHON_BIN" -m venv "$VENV_DIR" 2>/dev/null; then
  echo "[python-setup] ERROR: python3 venv module unavailable (install python3-venv on Debian/Ubuntu)." >&2
  exit 1
fi

VENV_PY="$VENV_DIR/bin/python"
"$VENV_PY" -m pip install --upgrade --no-cache-dir "pip==24.3.1" "wheel==0.45.1"

echo "[python-setup] Installing core scientific packages (requirements.txt)..."
"$VENV_PY" -m pip install --no-cache-dir -r "$ROOT_DIR/requirements.txt"

if [ "$INSTALL_DEV" = "true" ]; then
  echo "[python-setup] Installing CI dev/audit Python packages (requirements-dev.txt)..."
  "$VENV_PY" -m pip install --no-cache-dir -r "$ROOT_DIR/requirements-dev.txt"
fi

SHOULD_INSTALL_ML="false"
if [ "$INSTALL_ML_CPU" = "true" ]; then
  SHOULD_INSTALL_ML="true"
elif [ "$INSTALL_ML_CPU" = "auto" ]; then
  # Only auto-install heavy ML frameworks when host has >= 4096 MB RAM and >= 8192 MB free disk
  if [ "$FREE_MEM_MB" -ge 4096 ] && [ "$FREE_DISK_MB" -ge 8192 ]; then
    SHOULD_INSTALL_ML="true"
  else
    echo "[python-setup] Skipping optional heavy ML frameworks (requires >=4096MB free RAM and >=8192MB free disk; found ${FREE_MEM_MB}MB / ${FREE_DISK_MB}MB)."
  fi
fi

if [ "$SHOULD_INSTALL_ML" = "true" ]; then
  if [ "$HAS_GPU" = "true" ]; then
    echo "[python-setup] Note: NVIDIA GPU detected, installing CPU wheels by default for safety. Configure CUDA wheels explicitly if GPU inference is desired."
  fi
  echo "[python-setup] Installing optional ML CPU frameworks (requirements-ml-cpu.txt)..."
  if ! "$VENV_PY" -m pip install --no-cache-dir -r "$ROOT_DIR/requirements-ml-cpu.txt"; then
    echo "[python-setup] WARNING: One or more optional ML CPU packages failed to install. Core Zapp runtime can still proceed; capability probe will report missing packages honestly." >&2
  fi
fi

echo "[python-setup] Verifying installed Python capabilities..."
"$VENV_PY" -c "
import importlib, json
for mod in ['sympy','numpy','scipy','pandas','sklearn','torch','tensorflow','jax']:
    try:
        m = importlib.import_module(mod)
        print(json.dumps({'module': mod, 'installed': True, 'version': str(getattr(m, '__version__', 'installed'))}))
    except Exception as exc:
        print(json.dumps({'module': mod, 'installed': False, 'reason': str(exc)[:120]}))
"
