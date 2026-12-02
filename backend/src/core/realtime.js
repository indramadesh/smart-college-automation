// Socket.io holder. Each authenticated socket joins `user:<id>`; other rooms are joined on demand.
let io = null;

const setIO = (instance) => {
    io = instance;
};

const emitToUser = (userId, event, payload) => io?.to(`user:${userId}`).emit(event, payload);
const emitToRoom = (room, event, payload) => io?.to(room).emit(event, payload);

module.exports = { setIO, emitToUser, emitToRoom };
