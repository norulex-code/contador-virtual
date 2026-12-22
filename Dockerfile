FROM node:22-slim
RUN apt-get update && apt-get install -y --no-install-recommends openssl ca-certificates && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY package.json ./
COPY src ./src
COPY publico ./publico
RUN mkdir -p /app/dados && chown node:node /app/dados
USER node
ENV HOST=0.0.0.0 BANCO=/app/dados/contador.db TZ=America/Sao_Paulo
EXPOSE 8080
HEALTHCHECK CMD node -e "fetch('http://127.0.0.1:8080/api/saude').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"
CMD ["node","src/servidor.js"]
