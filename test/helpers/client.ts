import { TestApp } from './app';

export interface Res<T = any> {
  status: number;
  body: any;
  /** `body.data` (the TransformInterceptor envelope payload) */
  data: T;
  text: string;
  headers: Record<string, string>;
}

export interface CallOpts {
  token?: string | null;
  body?: any;
  query?: Record<string, any>;
  headers?: Record<string, string>;
  /** multipart form fields */
  form?: Record<string, string>;
  /** multipart file: [field, buffer, filename, contentType] */
  file?: [string, Buffer, string, string];
}

const PREFIX = '/api/v1';

/** Thin typed wrapper around supertest so specs read like `await api.get('/meals', { token })`. */
export class Api {
  constructor(private readonly t: TestApp) {}

  async call(method: 'get' | 'post' | 'patch' | 'put' | 'delete', path: string, o: CallOpts = {}): Promise<Res> {
    let r = (this.t.http() as any)[method](path.startsWith('/api') ? path : PREFIX + path);
    if (o.token) r = r.set('Authorization', `Bearer ${o.token}`);
    if (o.headers) for (const [k, v] of Object.entries(o.headers)) r = r.set(k, v);
    if (o.query) r = r.query(o.query);
    if (o.form || o.file) {
      for (const [k, v] of Object.entries(o.form ?? {})) r = r.field(k, v);
      if (o.file) r = r.attach(o.file[0], o.file[1], { filename: o.file[2], contentType: o.file[3] });
    } else if (o.body !== undefined) r = r.send(o.body);
    const res = await r;
    return { status: res.status, body: res.body, data: res.body?.data, text: res.text ?? '', headers: res.headers as any };
  }
  get = (p: string, o?: CallOpts) => this.call('get', p, o);
  post = (p: string, o?: CallOpts) => this.call('post', p, o);
  patch = (p: string, o?: CallOpts) => this.call('patch', p, o);
  put = (p: string, o?: CallOpts) => this.call('put', p, o);
  delete = (p: string, o?: CallOpts) => this.call('delete', p, o);
}
