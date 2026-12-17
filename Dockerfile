FROM node:22-alpine
WORKDIR /app
COPY server.js .
COPY dist dist
CMD ["node", "server.js"]
