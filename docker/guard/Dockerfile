
FROM node:22-slim

WORKDIR /usr/local/guard

COPY package*.json ./
RUN npm install --omit=dev

COPY . .

EXPOSE 3000

CMD ["npm", "start"]