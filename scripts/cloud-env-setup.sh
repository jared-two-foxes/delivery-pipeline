#!/usr/bin/env bash
# Setup script for the "delivery-pipeline" cloud environment.
# For Codex Cloud, run this checked-in script with --codex --cli as the task user.
# Paste into the environment's setup script field (or run as root on a fresh container).
# Runs only on fresh container builds, not on resume.
set -e
export PATH="$HOME/.cargo/bin:$PATH"
codex_tools_dir="$HOME/.local/share/delivery-pipeline"

setup_codex() {
  local repo_dir tools_dir=$codex_tools_dir bin_dir="$HOME/.local/bin"
  local rustup_script skill target required_tool transport=$1
  local -a required=(node npm python3 git)
  case "$transport" in
    --cli) ;;
    --mcp) required+=(codex) ;;
    *) echo "Usage: --codex [--cli|--mcp]" >&2; return 2 ;;
  esac
  repo_dir=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)
  for required_tool in "${required[@]}"; do
    if ! command -v "$required_tool" >/dev/null; then
      echo "Delivery setup requires '$required_tool' on PATH." >&2
      return 1
    fi
  done
  mkdir -p "$tools_dir" "$bin_dir" "$HOME/.agents/skills"

  if ! command -v cargo >/dev/null; then
    rustup_script=$(mktemp)
    if ! curl -fsSL https://sh.rustup.rs -o "$rustup_script" \
      || ! sh "$rustup_script" -y --profile minimal --no-modify-path; then
      rm -f -- "$rustup_script"
      return 1
    fi
    rm -f -- "$rustup_script"
  fi

  install_rust_clis "$tools_dir"
  for required_tool in conductor executor review-cli; do
    link_codex_cli "$tools_dir/bin/$required_tool" "$bin_dir/$required_tool"
  done
  python3 -m venv "$tools_dir/venv"
  "$tools_dir/venv/bin/python" -m pip install "git+https://github.com/jared-two-foxes/scaffold.git"
  link_codex_cli "$tools_dir/venv/bin/scaffold" "$bin_dir/scaffold"
  export PATH="$tools_dir/bin:$tools_dir/venv/bin:$bin_dir:$PATH"
  npm ci --prefix "$repo_dir"
  link_codex_cli "$repo_dir/cli/delivery" "$bin_dir/delivery"
  if [ ! "$bin_dir/delivery" -ef "$repo_dir/cli/delivery" ]; then
    echo "Delivery setup cannot replace an unrelated $bin_dir/delivery." >&2
    return 1
  fi
  "$bin_dir/delivery" tools >/dev/null
  if [ "$transport" = --mcp ]; then
    node "$repo_dir/mcp/start.mjs" --check
    codex mcp add delivery --env "PATH=$PATH" -- "$(command -v node)" "$repo_dir/mcp/start.mjs"
  fi

  for skill in "$repo_dir"/skills/*/SKILL.md; do
    skill=$(dirname -- "$skill")
    target="$HOME/.agents/skills/${skill##*/}"
    if [ ! -e "$target" ] && [ ! -L "$target" ]; then
      ln -s -- "$skill" "$target"
    elif [ ! "$target" -ef "$skill" ]; then
      echo "Existing skill at $target kept. Read $skill/SKILL.md explicitly." >&2
    fi
  done

  cat > "$tools_dir/env.sh" <<'ENV'
export PATH="$HOME/.local/share/delivery-pipeline/bin:$HOME/.local/share/delivery-pipeline/venv/bin:$HOME/.local/bin:$PATH"
ENV
  if [ "${DELIVERY_SKIP_POSTGRES:-0}" != 1 ]; then
    start_codex_pg "$tools_dir/postgres" || echo "WARNING: local PostgreSQL 16 setup failed" >&2
  fi
  echo "Delivery setup complete ($transport). Skills: $repo_dir/skills"
  echo 'For each new shell: source "$HOME/.local/share/delivery-pipeline/env.sh"'
}

link_codex_cli() {
  if [ ! -x "$1" ]; then
    echo "Delivery setup expected an executable at '$1'." >&2
    return 1
  fi
  if [ -e "$2" ] || [ -L "$2" ]; then
    if [ "$1" -ef "$2" ]; then
      return 0
    fi
    if [ -x "$2" ]; then
      echo "Delivery setup kept existing '$2'. The managed PATH prefers '$1'." >&2
      return 0
    fi
    echo "Delivery setup cannot link '$2' because that path already exists." >&2
    return 1
  fi
  ln -s -- "$1" "$2"
}

install_rust_clis() {
  cargo install --root "$1" --force --git https://github.com/jared-two-foxes/conductor.git
  cargo install --root "$1" --force --git https://github.com/jared-two-foxes/review.git review-cli
  cargo install --root "$1" --force --git https://github.com/jared-two-foxes/executor.git
}

start_codex_pg() {
  local pgbin=/usr/lib/postgresql/16/bin pgdata=$1
  [ -x "$pgbin/initdb" ] || return 1
  "$pgbin/pg_isready" -q -h localhost && return 0
  if [ ! -f "$pgdata/PG_VERSION" ]; then
    "$pgbin/initdb" -D "$pgdata" -U postgres -A trust || return 1
  fi
  PGHOST=localhost "$pgbin/pg_ctl" -D "$pgdata" -l "$pgdata/server.log" \
    -o "-h localhost -k '$pgdata'" -w start
}

if [ "${1:-}" = --codex ]; then
  set -E
  trap 'status=$?; echo "Delivery Codex setup failed at line $LINENO (exit $status)." >&2' ERR
  if [ "$#" -gt 2 ]; then echo "Usage: --codex [--cli|--mcp]" >&2; exit 2; fi
  # Preserve the original registration behaviour for existing --codex setups.
  if [ "$#" -eq 1 ]; then set -- --codex --mcp; fi
  setup_codex "$2"
  exit
fi
if [ "${1:-}" = --start-codex-postgres ]; then
  start_codex_pg "$codex_tools_dir/postgres"
  exit
fi

# Rust CLIs -> /usr/local/bin
install_rust_clis /usr/local
# Scaffold straight from GitHub
pip install "git+https://github.com/jared-two-foxes/scaffold.git"
# Repo dependencies for npm test, wherever the checkout is
for d in ./*/; do
  if [ -f "$d/mcp/start.mjs" ]; then (cd "$d" && npm ci); fi
done
# Claude Code plugin: skills and MCP server
if claude plugin marketplace add jared-two-foxes/delivery-pipeline \
   && claude plugin install delivery-pipeline@delivery-pipeline; then
  # Pull latest main into the marketplace clone and plugin cache (non-fatal)
  claude plugin marketplace update delivery-pipeline || echo "WARNING: marketplace update failed" >&2
  claude plugin update delivery-pipeline@delivery-pipeline || echo "WARNING: plugin update failed" >&2
  P=$(claude plugin list --json | grep -o '"installPath": *"[^"]*"' | head -1 | sed 's/.*: *"//;s/"//')
  (cd "$P" && npm ci)
else
  echo "WARNING: delivery-pipeline plugin install failed" >&2
fi
# Local PostgreSQL 16 for SQLx tests (trust auth, localhost only). Non-fatal on failure.
PGBIN=/usr/lib/postgresql/16/bin
PGDATA=/var/lib/ordna-pg
start_pg() {
  [ -x "$PGBIN/initdb" ] || return 1
  id postgres >/dev/null 2>&1 || useradd -r -m postgres || return 1
  mkdir -p "$PGDATA" && chown postgres "$PGDATA" || return 1
  [ -f "$PGDATA/PG_VERSION" ] || su -s /bin/sh postgres -c "$PGBIN/initdb -D $PGDATA -A trust" || return 1
  su -s /bin/sh postgres -c "$PGBIN/pg_ctl -D $PGDATA -l /tmp/ordna-pg.log -w start" || return 1
}
start_pg || echo "WARNING: local postgres setup failed" >&2
# Setup scripts run only on fresh builds, not on resume. Also start Postgres at every session start.
cat > /usr/local/bin/ordna-pg-start <<'EOF'
#!/bin/sh
# Idempotent: start the environment's local Postgres if it is not accepting connections.
PGBIN=/usr/lib/postgresql/16/bin
PGDATA=/var/lib/ordna-pg
[ -f "$PGDATA/PG_VERSION" ] || exit 0
"$PGBIN/pg_isready" -q -h localhost && exit 0
su -s /bin/sh postgres -c "$PGBIN/pg_ctl -D $PGDATA -l /tmp/ordna-pg.log -w start" >/dev/null 2>&1
exit 0
EOF
chmod +x /usr/local/bin/ordna-pg-start
mkdir -p "$HOME/.claude"
python3 - <<'EOF' || echo "WARNING: SessionStart hook setup failed" >&2
import json, os
p = os.path.expanduser("~/.claude/settings.json")
s = json.load(open(p)) if os.path.exists(p) else {}
hooks = s.setdefault("hooks", {}).setdefault("SessionStart", [])
cmd = "/usr/local/bin/ordna-pg-start"
if not any(h.get("command") == cmd for g in hooks for h in g.get("hooks", [])):
    hooks.append({"hooks": [{"type": "command", "command": cmd}]})
json.dump(s, open(p, "w"), indent=2)
EOF
