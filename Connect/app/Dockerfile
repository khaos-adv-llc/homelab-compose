FROM node:24-slim

ENV NODE_ENV=production
WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts && npm cache clean --force

COPY *.js ./
COPY public ./public

# Fail the build, not the deploy, if a module doesn't load.
RUN node --input-type=module -e "await import('/app/server.js')"

USER node

# Pangolin's newt reads EXPOSE to offer this container as a target.
EXPOSE 8080

CMD ["node", "server.js"]
