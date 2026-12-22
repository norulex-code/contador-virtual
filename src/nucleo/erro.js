export class ErroHttp extends Error { constructor(status, msg, codigo) { super(msg); this.status = status; this.codigo = codigo; } }
export const exigir = (cond, msg, status = 400) => { if (!cond) throw new ErroHttp(status, msg); };
