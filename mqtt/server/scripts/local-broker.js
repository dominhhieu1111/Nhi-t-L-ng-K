// Broker MQTT cục bộ (không TLS) CHỈ để chạy thử trên máy, thay cho EMQX Serverless.
// Chạy: npm run local-broker  → rồi đặt MQTT_URL=mqtt://localhost:1883 trong .env
import net from 'node:net';
import { Aedes } from 'aedes';

const port = Number(process.env.LOCAL_BROKER_PORT || 1883);
const broker = await Aedes.createBroker();
const server = net.createServer(broker.handle);

broker.on('client', (c) => console.log(`[broker] + ${c.id}`));
broker.on('clientDisconnect', (c) => console.log(`[broker] - ${c.id}`));
server.listen(port, () => console.log(`[broker] MQTT cục bộ tại mqtt://localhost:${port} (không mã hoá, chỉ để thử)`));

process.on('SIGINT', () => broker.close(() => server.close(() => process.exit(0))));
