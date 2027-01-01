FROM node:24-slim

ENV NODE_ENV=production
WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts && npm cache clean --force

COPY *.js ./
COPY public ./public
COPY admin ./admin

# Fail the build, not the deploy, if a module doesn't load.
RUN node --input-type=module -e "await import('/app/server.js'); await import('/app/door.js')"

USER node

EXPOSE 8080

CMD ["node", "server.js"]
