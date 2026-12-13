FROM node:18-alpine

RUN apk add --no-cache python3 poppler-utils

WORKDIR /app

COPY package*.json ./
RUN npm install

COPY . .

EXPOSE 4000

CMD ["npm", "start"]
