
FROM node:22.23.4-slim

WORKDIR /usr/local/guard

COPY package*.json ./
RUN npm install --omit=dev

COPY . .

EXPOSE 3000

CMD ["npm", "start"]