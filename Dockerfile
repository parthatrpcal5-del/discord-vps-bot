FROM node:20-alpine

# Install dependencies for native modules
RUN apk add --no-cache python3 make g++ openssh-client

WORKDIR /app

# Copy package files first for layer caching
COPY package*.json ./
RUN npm ci --only=production

# Copy source
COPY . .

# Create logs directory
RUN mkdir -p logs

# Run as non-root user
RUN addgroup -S botuser && adduser -S botuser -G botuser
RUN chown -R botuser:botuser /app
USER botuser

EXPOSE 3000

CMD ["node", "src/index.js"]
