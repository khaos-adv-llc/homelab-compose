# FlareSolverr with Debian's current security updates applied.
#
# Upstream's newest image (v3.5.2, built 2026-09-12) ships Chromium 152 and an
# unpatched Brotli, both with flaws known to be exploited. Drop this build and
# go back to ghcr.io/flaresolverr/flaresolverr once upstream releases an image
# newer than the fixes. See "Patched FlareSolverr" in ../README.md.
#
# Kept free of BuildKit-only syntax: Arcane may use Docker's classic builder.

FROM ghcr.io/flaresolverr/flaresolverr:v3.5.2 AS patched

USER root

# Upstream moves chromedriver out of its package to /app, so an upgrade alone
# would leave the old driver there, and it must match Chromium. --reinstall
# puts the packaged file back even if the base image is already up to date.
RUN set -eu; \
    export DEBIAN_FRONTEND=noninteractive; \
    apt-get update; \
    apt-get install -y --no-install-recommends chromium chromium-common chromium-driver libbrotli1; \
    apt-get upgrade -y; \
    apt-get install -y --no-install-recommends --reinstall chromium-driver; \
    mv -f /usr/bin/chromedriver /app/chromedriver; \
    chown flaresolverr:flaresolverr /app/chromedriver; \
    rm -rf /var/lib/apt/lists/*

# Stop the build if the fixes for the known-exploited flaws are missing
# (CVE-2026-87491, CVE-2026-125350, CVE-2026-111497) or the versions differ.
RUN set -eu; \
    chromium_pkg="$(dpkg-query -W -f='${Version}' chromium)"; \
    brotli_pkg="$(dpkg-query -W -f='${Version}' libbrotli1)"; \
    dpkg --compare-versions "$chromium_pkg" ge '156.0.8078.108-1~deb12u1'; \
    dpkg --compare-versions "$brotli_pkg" ge '1.0.9-2+deb12u1'; \
    driver="$(/app/chromedriver --version | awk '{print $2}')"; \
    case "$chromium_pkg" in "$driver"-*) ;; *) echo "Chromium $chromium_pkg and chromedriver $driver differ" >&2; exit 1 ;; esac; \
    echo "Chromium $chromium_pkg, chromedriver $driver, Brotli $brotli_pkg"

USER flaresolverr

# Start the browser the way FlareSolverr does. If it can't start, the build
# fails and the running container is left alone. Done in its own stage so
# temporary browser files stay out of the final image.
FROM patched AS smoke-test
RUN timeout 180 python -c "import utils; print(utils.get_user_agent())" \
    && touch /tmp/browser-ok

FROM patched
COPY --from=smoke-test /tmp/browser-ok /tmp/browser-ok
