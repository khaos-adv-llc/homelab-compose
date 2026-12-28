#!/usr/bin/env bash
# env-cutover.sh -- move a stack from a rendered /docker/<stack>/.env to
# Arcane's in-memory Infisical provider, one reversible step at a time.
#
# Prints variable NAMES and same/changed only, never a value.
# See scripts/SECRETS-MIGRATION.md for the full runbook.
#
# Usage (on the Docker host, as root):
#   env-cutover.sh collisions Stack [Stack ...]  # same name in several folders?
#   env-cutover.sh drift Stack [Stack ...]  # would a redeploy load different values?
#   env-cutover.sh check    <stack>   # is Infisical complete and up to date?
#   env-cutover.sh retire   <stack>   # move .env aside; stop the timer rendering it
#   env-cutover.sh retire   <stack> --no-redeploy  # stopped, or uses no variables
#   env-cutover.sh verify   <stack>   # after the Arcane redeploy: anything change?
#   env-cutover.sh rollback <stack>   # put .env back
#   env-cutover.sh purge    <stack>   # delete the set-aside copy for good
#   env-cutover.sh status             # list env files still on disk (names only)

set -euo pipefail
umask 077

REPO_ROOT="${REPO_ROOT:-/docker}"
STATE_DIR="${STATE_DIR:-/docker/.infisical}"       # root-owned
MANAGED_LIST="$STATE_DIR/arcane-managed"           # also read by render-env.sh
RETIRED_DIR="$STATE_DIR/retired"
RENDER="${RENDER:-$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/render-env.sh}"

# These must start without Arcane's provider, so they keep local files:
# Infisical is the source, Arcane is the client, postgres is Arcane's database.
BOOTSTRAP=" arcane Infisical postgres "

TMP="$(mktemp -d)"
trap 'rm -rf -- "${TMP:?}"' EXIT

die() { echo "ERROR: $*" >&2; exit 1; }

need_stack() {
    [[ "$1" =~ ^[A-Za-z0-9_-]+$ ]] || die "invalid stack name '$1'"
    [[ -d "$REPO_ROOT/$1" ]] || die "$REPO_ROOT/$1 does not exist"
}

compose_file() {
    local f
    for f in compose.yaml compose.yml docker-compose.yaml docker-compose.yml; do
        [[ -f "$REPO_ROOT/$1/$f" ]] && { echo "$REPO_ROOT/$1/$f"; return; }
    done
    die "no compose file in $REPO_ROOT/$1"
}

# Fresh export from Infisical into a private scratch dir.
fresh() {
    REPO_ROOT="$TMP/fresh" "$RENDER" "$1" >/dev/null || die "could not export /$1 from Infisical"
}

digest() { sha256sum | cut -d' ' -f1; }

emit_digest() { [[ -z "$1" ]] || printf '%s\t%s\n' "$1" "$(printf '%s' "$2" | digest)"; }

# dotenv file -> "NAME<TAB>digest" (continuation lines belong to the last name).
digest_dotenv() {
    local line key="" value=""
    while IFS= read -r line || [[ -n "$line" ]]; do
        if [[ "$line" =~ ^([A-Za-z_][A-Za-z0-9_.-]*)=(.*)$ ]]; then
            emit_digest "$key" "$value"
            key="${BASH_REMATCH[1]}"
            value="${BASH_REMATCH[2]}"
        elif [[ -n "$key" && -n "$line" && "$line" != \#* ]]; then
            value+=$'\n'"$line"
        fi
    done < "$1"
    emit_digest "$key" "$value"
}

# Names compose references with no default, ignoring comments and $${X}.
# $2 is a regex for what follows the name: '' for ${X}, ':?\?[^}]*' for ${X:?msg}.
referenced_names() {
    local file
    file="$(compose_file "$1")"
    { grep -vE '^[[:space:]]*#' "$file" || true; } \
        | sed 's/\$\${/{/g' \
        | { grep -oE "\\\$\\{[A-Za-z_][A-Za-z0-9_]*$2\\}" || true; } \
        | sed -E 's/^\$\{([A-Za-z0-9_]+).*/\1/' | sort -u
}

# Compare two "NAME<TAB>digest" files; prints names only. Non-zero if different.
compare() {
    awk -F'\t' -v first="$1" -v a="$3" -v b="$4" '
        FILENAME == first { old[$1] = $2; next }
        { seen[$1] = 1
          if (!($1 in old))       { print "  only in " b ": " $1; bad = 1 }
          else if (old[$1] != $2) { print "  differs: " $1; bad = 1 } }
        END { for (k in old) if (!(k in seen)) { print "  only in " a ": " k; bad = 1 }
              exit bad }' "$1" "$2"
}

cmd_check() {
    local s="$1" bad=0 name empty
    fresh "$s"
    digest_dotenv "$TMP/fresh/$s/.env" > "$TMP/new"

    if [[ -f "$REPO_ROOT/$s/.env" ]]; then
        digest_dotenv "$REPO_ROOT/$s/.env" > "$TMP/old"
        if compare "$TMP/old" "$TMP/new" ".env on disk" "Infisical"; then
            echo "ok: .env on disk matches Infisical"
        else
            bad=1
        fi
    fi

    # Names with a real value; an empty one trips ${X:?} just like a missing one.
    # The export writes an empty value as ''.
    empty="$(printf '' | digest) $(printf "''" | digest) $(printf '""' | digest)"
    awk -F'\t' -v e="$empty" 'index(e, $2) == 0 { print $1 }' "$TMP/new" > "$TMP/filled"
    referenced_names "$s" ':?\?[^}]*' > "$TMP/required"
    while IFS= read -r name; do
        grep -qxF "$name" "$TMP/filled" && continue
        echo "  required by compose, missing or empty in Infisical /$s: $name"
        bad=1
    done < "$TMP/required"
    # Already blank today, so not a blocker.
    referenced_names "$s" '' > "$TMP/optional"
    while IFS= read -r name; do
        cut -f1 "$TMP/new" | grep -qxF "$name" && continue
        echo "  warning: not in Infisical /$s, will be blank unless set globally: $name"
    done < "$TMP/optional"

    # Arcane silently drops names that are not plain shell identifiers.
    while IFS= read -r name; do
        echo "  Arcane will skip this name (use letters, digits, _): $name"
        bad=1
    done < <(cut -f1 "$TMP/new" | grep -E '[.-]' || true)

    [[ "$bad" -eq 0 ]] || { echo "NOT READY: $s"; return 1; }
    echo "READY: $s"
}

cmd_collisions() {
    local s
    for s in "$@"; do
        need_stack "$s"
        fresh "$s"
        digest_dotenv "$TMP/fresh/$s/.env" > "$TMP/one"
        awk -F'\t' -v s="$s" '{ print $1 "\t" $2 "\t" s }' "$TMP/one"
    done > "$TMP/all"
    awk -F'\t' '
        { n[$1]++; where[$1] = where[$1] " " $3
          if (($1 in d) && d[$1] != $2) diff[$1] = 1
          d[$1] = $2 }
        END { for (k in n) if (n[k] > 1) {
                  print ((k in diff) ? "CONFLICT (values differ): " : "shared (same value): ") k " --" where[k]
                  if (k in diff) bad = 1 }
              if (!bad) print "ok: no conflicting names"
              exit bad }' "$TMP/all"
}

containers() {
    docker ps -q --no-trunc --filter "label=com.docker.compose.project.working_dir=$REPO_ROOT/$1"
}

# Salted digests of everything a compose variable can reach in a container.
fingerprint() {
    local s="$1" salt="$2" id svc kind line label
    for id in $(containers "$s"); do
        svc="$(docker inspect -f '{{index .Config.Labels "com.docker.compose.service"}}' "$id")"
        docker inspect -f '{{range .Config.Env}}{{printf "env %q\n" .}}{{end}}{{range $k, $v := .Config.Labels}}{{printf "label %q\n" (printf "%s=%s" $k $v)}}{{end}}{{printf "command %q\n" (json .Config.Cmd)}}{{printf "user %q\n" .Config.User}}{{printf "image %q\n" .Config.Image}}' "$id" > "$TMP/inspect"
        while IFS= read -r line; do
            [[ -n "$line" ]] || continue
            kind="${line%% *}"
            label="$kind"
            if [[ "$kind" == env || "$kind" == label ]]; then
                label="${line#* \"}"
                label="$kind ${label%%=*}"
                # Compose and image bookkeeping changes on every redeploy.
                case "$label" in "label com.docker."*|"label org.opencontainers."*) continue ;; esac
            fi
            printf '%s: %s\t%s\n' "$svc" "$label" "$(printf '%s%s' "$salt" "$line" | digest)"
        done < "$TMP/inspect"
    done
}

# Every container of a stack, stopped ones included, with everything a compose
# variable can reach. Raw lines first, because JSON escapes some characters.
running_config() {
    local id
    for id in $(docker ps -aq --no-trunc --filter "label=com.docker.compose.project.working_dir=$REPO_ROOT/$1"); do
        docker inspect -f '{{range .Config.Env}}{{println .}}{{end}}{{range $k, $v := .Config.Labels}}{{println $v}}{{end}}{{range .Config.Cmd}}{{println .}}{{end}}' "$id"
        docker inspect "$id"
    done
}

# Compare Infisical with what the containers were created with. A container can
# outlive a change to its .env, so a stale value stays hidden until a redeploy.
cmd_drift() {
    local s="$1" name line value bad=0
    running_config "$s" > "$TMP/running"
    [[ -s "$TMP/running" ]] || { echo "SKIPPED: $s has no containers to compare"; return 0; }
    fresh "$s"
    referenced_names "$s" '(:?[?-][^}]*)?' > "$TMP/used"
    while IFS= read -r name; do
        line="$(grep -m1 "^$name=" "$TMP/fresh/$s/.env" || true)"
        value="${line#*=}"
        case "$value" in
            \'*\'|\"*\") value="${value:1:${#value}-2}" ;;
            \'*|\"*) echo "  not compared (spans several lines): $name"; continue ;;
        esac
        if [[ -z "$value" ]]; then
            echo "  note: missing or empty in Infisical /$s, so compose uses blank or its default: $name"
            continue
        fi
        # Pattern comes from a pipe, so the value never appears in "ps".
        grep -qF -f <(printf '%s\n' "$value") "$TMP/running" && continue
        echo "  Infisical's value is not in any container: $name"
        bad=1
    done < "$TMP/used"
    [[ "$bad" -eq 0 ]] || { echo "DRIFT: $s would get different values if redeployed"; return 1; }
    echo "SAME: $s"
}

cmd_retire() {
    local s="$1" mode="${2:-}"
    [[ "$BOOTSTRAP" != *" $s "* ]] || die "$s must keep its local files (bootstrap stack)"
    [[ -f "$REPO_ROOT/$s/.env" ]] || die "$REPO_ROOT/$s/.env not found -- already retired?"
    [[ ! -e "$RETIRED_DIR/$s.env" ]] || die "$RETIRED_DIR/$s.env already exists -- purge or rollback first"
    cmd_check "$s" || die "fix the items above first; nothing was changed"
    if [[ "$mode" != --no-redeploy && "${ALLOW_DRIFT:-}" != 1 ]]; then
        cmd_drift "$s" || die "correct Infisical first, or rerun with ALLOW_DRIFT=1 if its values are the right ones; nothing was changed"
    fi

    containers "$s" > "$TMP/ids"
    if [[ "$mode" == --no-redeploy ]]; then
        referenced_names "$s" '(:?\?[^}]*)?' > "$TMP/all_refs"
        [[ ! -s "$TMP/ids" || ! -s "$TMP/all_refs" ]] \
            || die "$s is running and uses variables, so it needs a redeploy; drop --no-redeploy"
    elif [[ ! -s "$TMP/ids" ]]; then
        die "found no running containers for $s, so it could not be verified. If it really is stopped, add --no-redeploy"
    fi

    mkdir -p "$RETIRED_DIR"
    if [[ "$mode" != --no-redeploy ]]; then
        head -c 32 /dev/urandom | digest > "$RETIRED_DIR/$s.salt"
        fingerprint "$s" "$(cat "$RETIRED_DIR/$s.salt")" > "$RETIRED_DIR/$s.before"
        [[ -s "$RETIRED_DIR/$s.before" ]] || die "could not fingerprint $s; its .env was not touched"
        cp "$TMP/ids" "$RETIRED_DIR/$s.ids"
    fi

    # List first: otherwise the hourly timer could re-create the file.
    grep -qxF "$s" "$MANAGED_LIST" 2>/dev/null || echo "$s" >> "$MANAGED_LIST"
    mv "$REPO_ROOT/$s/.env" "$RETIRED_DIR/$s.env"
    chown 0:0 "$RETIRED_DIR/$s.env" 2>/dev/null || true
    chmod 600 "$RETIRED_DIR/$s.env"
    echo "retired $s. Running containers are untouched."
    [[ "$mode" == --no-redeploy ]] || echo "Next: in Arcane, take $s Down then Up, then run: $0 verify $s"
}

cmd_verify() {
    local s="$1" f
    [[ -s "$RETIRED_DIR/$s.before" ]] || die "no snapshot for $s -- run retire first"
    for f in .env .env.git project.env; do
        [[ ! -e "$REPO_ROOT/$s/$f" ]] || die "$REPO_ROOT/$s/$f exists and overrides the provider; find out what wrote it"
    done
    containers "$s" > "$TMP/ids"
    [[ -s "$TMP/ids" ]] || die "no running containers for $s"
    # An old container still has its old values, so comparing it proves nothing.
    if grep -qxFf "$RETIRED_DIR/$s.ids" "$TMP/ids"; then
        die "INCONCLUSIVE: some containers predate retire. Take $s Down then Up in Arcane, then retry"
    fi
    fingerprint "$s" "$(cat "$RETIRED_DIR/$s.salt")" > "$TMP/after"
    if compare "$RETIRED_DIR/$s.before" "$TMP/after" "old containers" "new containers"; then
        echo "VERIFIED: $s has exactly the same configuration as before"
    else
        echo "CHANGED: if a name above is one of yours, roll back. Names that come from"
        echo "the image itself (*_VERSION, PATH, ...) only mean a newer image was pulled."
        return 1
    fi
}

drop_snapshot() {
    rm -f -- "${RETIRED_DIR:?}/${1:?}.before" "${RETIRED_DIR:?}/${1:?}.salt" "${RETIRED_DIR:?}/${1:?}.ids"
}

cmd_rollback() {
    local s="$1"
    [[ -f "$RETIRED_DIR/$s.env" ]] || die "no set-aside copy for $s. Use: $RENDER $s"
    [[ ! -e "$REPO_ROOT/$s/.env" ]] || die "$REPO_ROOT/$s/.env already exists"
    mv "$RETIRED_DIR/$s.env" "$REPO_ROOT/$s/.env"
    chown --reference="$REPO_ROOT/$s" "$REPO_ROOT/$s/.env" 2>/dev/null || true
    { grep -vxF "$s" "$MANAGED_LIST" || true; } > "$TMP/list"
    cat "$TMP/list" > "$MANAGED_LIST"
    drop_snapshot "$s"
    echo "rolled back $s. Redeploy it in Arcane; .env overrides the provider again."
}

cmd_purge() {
    local s="$1"
    [[ -f "$RETIRED_DIR/$s.env" ]] || die "nothing to purge for $s"
    rm -f -- "${RETIRED_DIR:?}/${s:?}.env"
    drop_snapshot "$s"
    echo "purged $s. Infisical now holds the only managed copy."
}

cmd_status() {
    echo "No longer rendered to disk:"
    if [[ -s "$MANAGED_LIST" ]]; then sed 's/^/  /' "$MANAGED_LIST"; else echo "  (none yet)"; fi
    echo "Env files still on disk:"
    find "$REPO_ROOT" -maxdepth 2 -type f \( -name '.env' -o -name '.env.*' -o -name 'project.env' \) \
        ! -name '*.example' ! -path "$STATE_DIR/*" | sort | sed 's/^/  /'
    echo "Set aside, awaiting purge:"
    if [[ -d "$RETIRED_DIR" ]]; then find "$RETIRED_DIR" -name '*.env' | sort | sed 's/^/  /'; fi
}

cmd="${1:-}"
[[ $# -eq 0 ]] || shift
case "$cmd" in
    status) cmd_status ;;
    drift)
        [[ $# -ge 1 ]] || die "usage: $0 drift <stack> [<stack> ...]"
        rc=0
        for s in "$@"; do need_stack "$s"; cmd_drift "$s" || rc=1; done
        exit "$rc" ;;
    collisions) [[ $# -ge 2 ]] || die "name at least two stacks"; cmd_collisions "$@" ;;
    retire)
        [[ $# -eq 1 || ( $# -eq 2 && "$2" == --no-redeploy ) ]] || die "usage: $0 retire <stack> [--no-redeploy]"
        need_stack "$1"
        cmd_retire "$@" ;;
    check|verify|rollback|purge)
        [[ $# -eq 1 ]] || die "usage: $0 $cmd <stack>"
        need_stack "$1"
        "cmd_$cmd" "$1" ;;
    *) sed -n '2,17p' "$0" | sed 's/^# \{0,1\}//'; exit 1 ;;
esac
