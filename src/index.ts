import debug from 'debug';
import dotenv from 'dotenv';
import express from 'express';
import http from 'http';
import { Server as SocketIO } from 'socket.io';

import { metrics } from './prometheus';

type UserToFollow = {
    socketId: string;
    username: string;
};
type OnUserFollowedPayload = {
    action: 'FOLLOW' | 'UNFOLLOW';
    userToFollow: UserToFollow;
};

const serverDebug = debug('server');
const ioDebug = debug('io');
const socketDebug = debug('socket');

dotenv.config(
  process.env.NODE_ENV === 'development'
      ? { path: '.env.development' }
      : { path: '.env.production' }
);

const app = express();
const port = process.env.PORT || (process.env.NODE_ENV === 'development' ? 3002 : 80); // default port to listen
const userLimit = Number(process.env.USER_LIMIT) || Infinity;

app.use(express.static('public'));

app.get('/', (req, res) => {
    res.send('Excalidraw backend is up :)');
});

const server = http.createServer(app);

server.listen(port, () => {
    serverDebug(`listening on port: ${port}`);
});

const io = new SocketIO(server, {
    transports: [ 'websocket' ],
    cors: {
        allowedHeaders: [ 'Content-Type', 'Authorization' ],
        origin: process.env.CORS_ORIGIN || '*'
    },
    allowEIO3: true,
    maxHttpBufferSize: 20e6,
    pingTimeout: 60000
});

// listens on host:9090/metrics
metrics(io, {
    collectDefaultMetrics: true
});

io.on('connection', socket => {
    serverDebug(`connection established! ${socket.conn.request.url}`);
    ioDebug('connection established!');
    io.to(`${socket.id}`).emit('init-room');
    socket.on('join-room', async roomID => {
        if (typeof roomID !== 'string') {
            return;
        }

        serverDebug(`${socket.id} has joined ${roomID} for url ${socket.conn.request.url}`);
        await socket.join(roomID);
        const sockets = await io.in(roomID).fetchSockets();

        if (sockets.length > userLimit) {
            serverDebug(`${socket.id} rejected from ${roomID}: user limit (${userLimit}) reached`);
            socket.emit('room-full');
            socket.leave(roomID);
            socket.disconnect(true);

            return;
        }

        if (sockets.length <= 1) {
            io.to(`${socket.id}`).emit('first-in-room');
        } else {
            socketDebug(`${socket.id} new-user emitted to room ${roomID}`);
            socket.broadcast.to(roomID).emit('new-user', socket.id);
        }

        io.in(roomID).emit(
        'room-user-change',
        sockets.map(clientSocket => clientSocket.id)
        );
    });

    /**
     * Whether this socket may broadcast to the given room: a room it has joined, or
     * its own follow room, where the followed user sends its viewport without joining.
     *
     * @param {unknown} roomID - The room the client wants to broadcast to.
     * @returns {boolean}
     */
    const canBroadcastTo = (roomID: unknown): roomID is string =>
        typeof roomID === 'string' && (socket.rooms.has(roomID) || roomID === `follow@${socket.id}`);

    socket.on(
      'server-broadcast',
      (roomID: string, encryptedData: ArrayBuffer, iv: Uint8Array) => {
          if (!canBroadcastTo(roomID)) {
              socketDebug(`${socket.id} cannot send updates to ${roomID}: not in the room`);

              return;
          }

          socketDebug(`${socket.id} sends update to ${roomID}`);
          socket.broadcast.to(roomID).emit('client-broadcast', encryptedData, iv);
      }
    );

    socket.on(
      'server-volatile-broadcast',
      (roomID: string, encryptedData: ArrayBuffer, iv: Uint8Array) => {
          if (!canBroadcastTo(roomID)) {
              socketDebug(`${socket.id} cannot send volatile updates to ${roomID}: not in the room`);

              return;
          }

          socketDebug(`${socket.id} sends volatile update to ${roomID}`);
          socket.volatile.broadcast
          .to(roomID)
          .emit('client-broadcast', encryptedData, iv);
      }
    );

    socket.on('disconnecting', async () => {
        socketDebug(`${socket.id} has disconnected`);
        for (const roomID of Array.from(socket.rooms)) {
            const otherClients = (await io.in(roomID).fetchSockets()).filter(
          _socket => _socket.id !== socket.id
            );

            const isFollowRoom = roomID.startsWith('follow@');

            if (!isFollowRoom && otherClients.length > 0) {
                socket.broadcast.to(roomID).emit(
            'room-user-change',
            otherClients.map(clientSocket => clientSocket.id)
                );
            }

            if (isFollowRoom && otherClients.length === 0) {
                const socketId = roomID.replace('follow@', '');

                io.to(socketId).emit('broadcast-unfollow');
            }
        }
    });

    socket.on('user-follow', async (payload: OnUserFollowedPayload) => {
        if (typeof payload?.userToFollow?.socketId !== 'string') {
            return;
        }

        const roomID = `follow@${payload.userToFollow.socketId}`;

        switch (payload.action) {
        case 'FOLLOW': {
            await socket.join(roomID);

            const sockets = await io.in(roomID).fetchSockets();
            const followedBy = sockets.map(clientSocket => clientSocket.id);

            io.to(payload.userToFollow.socketId).emit(
            'user-follow-room-change',
            followedBy
            );

            break;
        }
        case 'UNFOLLOW': {
            await socket.leave(roomID);

            const sockets = await io.in(roomID).fetchSockets();
            const followedBy = sockets.map(clientSocket => clientSocket.id);

            io.to(payload.userToFollow.socketId).emit(
            'user-follow-room-change',
            followedBy
            );

            break;
        }
        }
    });

    socket.on('disconnect', (reason, details) => {
        serverDebug(
            `${socket.id} was disconnected from url ${socket.conn.request.url} for the following reason: ${reason}
            ${JSON.stringify(details)}`
        );
        socket.removeAllListeners();
        socket.disconnect();
    });
});
