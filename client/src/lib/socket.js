import { io } from 'socket.io-client';

let socket = null;

export function getSocket() {
  if (!socket) socket = io({ autoConnect: true, reconnection: true });
  return socket;
}

export function closeSocket() {
  socket?.disconnect();
  socket = null;
}
