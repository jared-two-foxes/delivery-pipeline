#!/usr/bin/env bash
# Internal entry point. cloud-env-setup.sh validates public arguments.
set -euo pipefail
operation=$1
host=$2
repo=$(cd "$(dirname "$0")/.." && pwd -P)
root="$HOME/.local/share/delivery-pipeline"
bin="$HOME/.local/bin"
export PATH="$HOME/.cargo/bin:$PATH"

die() { echo "$*" >&2; exit 1; }

start_postgres() {
  local pg=/usr/lib/postgresql/16/bin data=${DELIVERY_PGDATA:-$root/postgres}
  local -a as=()
  [[ -x "$pg/initdb" ]] || return 1
  "$pg/pg_isready" -q -h localhost && return 0
  if (( EUID == 0 )); then
    data=${DELIVERY_PGDATA:-/var/lib/delivery-pipeline/postgres}
    as=(runuser -u postgres --)
    if [[ ! -d "$data" ]]; then
      install -d -m 700 -o postgres "$data" || return 1
    fi
  fi
  if [[ ! -f "$data/PG_VERSION" ]]; then
    "${as[@]}" "$pg/initdb" -D "$data" -U postgres -A trust || return 1
  fi
  "${as[@]}" "$pg/pg_ctl" -D "$data" -l "$data/server.log" \
    -o "-h localhost -k '$data'" -w start
}

if [[ $operation == postgres ]]; then start_postgres; exit; fi

restore() {
  if [[ $operation == resume ]]; then source "$root/env.sh"; fi
  if [[ $host == --claude && -n ${CLAUDE_ENV_FILE:-} ]]; then
    printf 'source %q\n' "$root/env.sh" >>"$CLAUDE_ENV_FILE"
  fi
  if [[ $host == --claude ]]; then
    node "$repo/scripts/cloud-stop-hook.mjs" || echo "Could not adjust the cloud Stop hook" >&2
  fi
  if [[ ${DELIVERY_SKIP_POSTGRES:-0} != 1 ]]; then
    start_postgres || echo "Optional PostgreSQL 16 unavailable" >&2
  fi
}

if [[ $operation == resume ]]; then
  restore
  "$bin/delivery" schema delivery_next >/dev/null
  exit
fi

# Keep local overrides in the environment, never source a lock file as code.
dependencies() {
  local name sha binary override url stamp
  for name in scaffold conductor review executor; do
    override=DELIVERY_${name^^}_REV
    sha=${!override:-$(awk -v key="$name" '$1 == key {print $2}' "$repo/scripts/cloud-dependencies.lock")}
    [[ $sha =~ ^[a-f0-9]{40}$ ]] || die "Invalid revision for $name"
    url=https://github.com/jared-two-foxes/$name.git
    binary="$root/bin/$name"
    if [[ $name == review ]]; then binary="$root/bin/review-cli"; fi
    if [[ $name == scaffold ]]; then binary="$root/venv/bin/scaffold"; fi
    stamp="$root/$name.rev"
    if [[ ! -x "$binary" || ! -f "$stamp" || $(cat "$stamp") != "$sha" ]]; then
      [[ $operation != doctor ]] || die "Missing or stale $name. Run update."
      if [[ $name == scaffold ]]; then
        python3 -m venv "$root/venv"
        "$root/venv/bin/python" -m pip install --force-reinstall "git+$url@$sha"
      else
        local -a packages=()
        if [[ $name == review ]]; then packages=(review-cli); fi
        cargo install --root "$root" --locked --force --git "$url" --rev "$sha" "${packages[@]}"
      fi
      [[ -x "$binary" ]] || die "Missing $binary"
      echo "$sha" > "$stamp"
    fi
    local link="$bin/${binary##*/}"
    if [[ $operation != doctor && ! -e "$link" && ! -L "$link" ]]; then ln -s "$binary" "$link"; fi
  done
}

ensure_link() {
  if [[ $operation != doctor && ! -e "$2" && ! -L "$2" ]]; then ln -s "$1" "$2"; fi
  [[ "$1" -ef "$2" ]] || die "Missing or conflicting link: $2. Existing files kept."
}

codex_adapter() {
  local skill transport=${1:-}
  if [[ -z $transport && -f $root/codex.transport ]]; then transport=$(cat "$root/codex.transport"); fi
  transport=${transport:---cli}
  if [[ $operation != doctor ]]; then mkdir -p "$HOME/.agents/skills"; fi
  for skill in "$repo"/skills/*/SKILL.md; do
    skill=${skill%/*}
    ensure_link "$skill" "$HOME/.agents/skills/${skill##*/}"
  done
  if [[ $transport == --mcp ]]; then
    node "$repo/mcp/start.mjs" --check
    if [[ $operation == doctor ]]; then
      codex mcp get delivery --json | node -e '
        const server = JSON.parse(require("fs").readFileSync(0));
        if (server.enabled === false || !server.transport?.args?.includes(process.argv[1])) process.exit(1);
      ' "$repo/mcp/start.mjs"
    else
      codex mcp add delivery --env "PATH=$PATH" -- "$(command -v node)" "$repo/mcp/start.mjs"
    fi
  fi
  if [[ $operation != doctor ]]; then echo "$transport" > "$root/codex.transport"; fi
}

if [[ $operation != doctor ]]; then
  mkdir -p "$root/bin" "$bin"
  if ! command -v cargo >/dev/null; then
    curl -fsSL https://sh.rustup.rs | sh -s -- -y --profile minimal --no-modify-path
  fi
  cat > "$root/env.sh" <<'ENV'
export PATH="$HOME/.local/share/delivery-pipeline/bin:$HOME/.local/share/delivery-pipeline/venv/bin:$HOME/.local/bin:$PATH"
ENV
  for setting in DELIVERY_PGDATA DELIVERY_SKIP_POSTGRES; do
    if [[ -n ${!setting:-} ]]; then printf 'export %s=%q\n' "$setting" "${!setting}" >>"$root/env.sh"; fi
  done
  npm ci --prefix "$repo"
fi
source "$root/env.sh"
dependencies
ensure_link "$repo/cli/delivery" "$bin/delivery"
"$bin/delivery" schema delivery_next >/dev/null
"$root/venv/bin/scaffold" --help >/dev/null
if [[ $host == --codex ]]; then
  codex_adapter "${3:-}"
else
  node "$repo/scripts/cloud-claude.mjs" "$operation"
fi
if [[ $operation == doctor ]]; then
  "$bin/delivery" doctor --review
else
  restore
  echo "Delivery ready. In new shells: source \"$root/env.sh\""
fi
