FROM node:24-alpine
WORKDIR /app
COPY --chown=node:node serve-ui.mjs index.html companion.js companion.css ./
USER node
EXPOSE 8080
CMD ["node", "serve-ui.mjs"]
