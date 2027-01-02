# The iptv-org guide downloader, which brings Node 22 and its site scripts in
# /epg. It is only published as "master".
FROM ghcr.io/iptv-org/epg:master

ENV NODE_ENV=production
WORKDIR /app

COPY package.json *.js ./

# Fail the build, not the deploy, if a module doesn't load or upstream moves the
# script this starts. The new volume takes its owner from /data.
RUN node --input-type=module -e "await import('/app/server.js')" \
    && test -f /epg/scripts/commands/epg/grab.ts \
    && mkdir -p /data && chown node:node /data

USER node

EXPOSE 8080

CMD ["node", "server.js"]
