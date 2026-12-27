#!/usr/bin/env bash
# This entry point also runs via curl | bash -s -- install --codex.
set -euo pipefail
bootstrap() {
  local root="$HOME/.local/share/delivery-pipeline" repo script=${BASH_SOURCE[0]:-}
  local remote=https://github.com/jared-two-foxes/delivery-pipeline.git
  case ${1:-} in
    install|update|doctor|resume) ;;
    --codex) [[ $# != 1 ]] || set -- --codex --mcp; set -- install "$@" ;;
    --claude) set -- install "$@" ;;
    --start-codex-postgres) set -- postgres --codex ;;
    "") set -- install --claude ;;
    *) echo "Expected install, update, doctor or resume" >&2; return 2 ;;
  esac
  case "${2:-}:${3:-}" in
    --codex:|--codex:--cli|--codex:--mcp|--claude:) ;;
    *) echo "Expected --codex [--cli|--mcp] or --claude" >&2; return 2 ;;
  esac
  [[ $# -le 3 ]] || return 2
  repo="$root/checkout"
  if [[ -n "$script" && -f "$script" ]]; then
    local here
    here=$(cd "$(dirname "$script")/.." && pwd -P)
    if [[ -f "$here/scripts/cloud-install.sh" && "$here" != "$repo" ]]; then
      exec bash "$here/scripts/cloud-install.sh" "$@"
    fi
  fi
  if [[ ! -d "$repo" ]]; then
    [[ $1 == install ]] || { echo 'Run install first' >&2; return 1; }
    mkdir -p "$root"
    git clone --depth 1 --branch main "$remote" "$repo" </dev/null
  fi
  [[ -d "$repo/.git" && $(git -C "$repo" config --get remote.origin.url) == "$remote" ]] ||
    { echo "Unexpected managed checkout at $repo" >&2; return 1; }
  if [[ $1 == update ]]; then
    [[ $(git -C "$repo" branch --show-current) == main ]] || { echo "Expected managed main branch" >&2; return 1; }
    [[ -z $(git -C "$repo" status --porcelain) ]] ||
      { echo "Managed checkout has local changes" >&2; return 1; }
    git -C "$repo" pull --ff-only origin main </dev/null
  fi
  exec bash "$repo/scripts/cloud-install.sh" "$@"
}
bootstrap "$@"
