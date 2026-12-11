// Minimal local SMTP capture server for audit purposes only.
// Listens on 127.0.0.1:2525, stores each message as qa-audit/mail/<id>.eml
const net = require('node:net');
const fs = require('node:fs');
const path = require('node:path');

const PORT = Number(process.env.SINK_PORT || 2525);
const OUT = path.join(__dirname, 'mail');
fs.mkdirSync(OUT, { recursive: true });

let counter = 0;

const server = net.createServer((socket) => {
  let buffer = '';
  let inData = false;
  let message = '';
  let envelope = { from: '', to: [] };
  let id = null;

  socket.setEncoding('utf8');
  socket.write('220 localhost ESMTP audit-sink\r\n');

  socket.on('data', (chunk) => {
    buffer += chunk;
    let idx;
    while ((idx = buffer.indexOf('\r\n')) !== -1) {
      const line = buffer.slice(0, idx);
      buffer = buffer.slice(idx + 2);

      if (inData) {
        if (line === '.') {
          inData = false;
          counter += 1;
          id = `${Date.now()}-${counter}`;
          const file = path.join(OUT, `${id}.eml`);
          fs.writeFileSync(
            file,
            JSON.stringify({ envelope, receivedAt: new Date().toISOString(), raw: message }, null, 2),
          );
          socket.write('250 2.0.0 OK captured\r\n');
          message = '';
          envelope = { from: '', to: [] };
        } else {
          message += (line.startsWith('..') ? line.slice(1) : line) + '\r\n';
        }
        continue;
      }

      const upper = line.toUpperCase();
      if (upper.startsWith('EHLO') || upper.startsWith('HELO')) {
        socket.write('250-localhost\r\n250-8BITMIME\r\n250-SMTPUTF8\r\n250 SIZE 52428800\r\n');
      } else if (upper.startsWith('MAIL FROM')) {
        envelope.from = line.slice(line.indexOf(':') + 1).trim();
        socket.write('250 2.1.0 OK\r\n');
      } else if (upper.startsWith('RCPT TO')) {
        envelope.to.push(line.slice(line.indexOf(':') + 1).trim());
        socket.write('250 2.1.5 OK\r\n');
      } else if (upper === 'DATA') {
        inData = true;
        socket.write('354 End data with <CR><LF>.<CR><LF>\r\n');
      } else if (upper === 'RSET') {
        envelope = { from: '', to: [] };
        message = '';
        socket.write('250 2.0.0 OK\r\n');
      } else if (upper === 'NOOP') {
        socket.write('250 2.0.0 OK\r\n');
      } else if (upper === 'QUIT') {
        socket.write('221 2.0.0 Bye\r\n');
        socket.end();
      } else if (upper.startsWith('AUTH')) {
        socket.write('502 5.5.1 Authentication not supported\r\n');
      } else {
        socket.write('250 2.0.0 OK\r\n');
      }
    }
  });

  socket.on('error', () => {});
});

server.listen(PORT, '127.0.0.1', () => {
  console.log(`SMTP audit sink listening on 127.0.0.1:${PORT}, output=${OUT}`);
});
