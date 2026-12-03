import { Injectable, OnApplicationBootstrap, OnApplicationShutdown } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import { InternalEvent } from '../enum.js';
import type { ModuleConfig } from '../moduleConfig.js';
import { ModuleConfigRepository } from '../repositories/moduleConfig.repository.js';
import { ResticProxy, ResticProxyThrottle, UNTHROTTLED } from './resticProxy.js';

@Injectable()
export class ResticProxyPool implements OnApplicationBootstrap, OnApplicationShutdown {
  static pool = new Map<string, Promise<ResticProxy>>();
  static available: Promise<boolean> | undefined;
  static throttle: ResticProxyThrottle = UNTHROTTLED;

  constructor(private readonly moduleConfig?: ModuleConfigRepository) {}

  onApplicationBootstrap() {
    ResticProxyPool.throttle = this.moduleConfig?.get().throttle ?? UNTHROTTLED;
  }

  isAvailable(): Promise<boolean> {
    ResticProxyPool.available ??= ResticProxy.isAvailable();
    return ResticProxyPool.available;
  }

  getProxy(apiUrl: string): Promise<ResticProxy> {
    return this.spawn(apiUrl, () => ResticProxy.create(apiUrl, ResticProxyPool.throttle));
  }

  async findProxy(apiUrl: string): Promise<ResticProxy | undefined> {
    try {
      return await ResticProxyPool.pool.get(apiUrl);
    } catch {
      return undefined;
    }
  }

  getEndpointsProxy(apiUrl: string, endpointsListen: string): Promise<ResticProxy> {
    return this.spawn(`endpoints:${endpointsListen}`, () =>
      ResticProxy.create(apiUrl, ResticProxyPool.throttle, endpointsListen),
    );
  }

  private spawn(key: string, create: () => Promise<ResticProxy>): Promise<ResticProxy> {
    const existing = ResticProxyPool.pool.get(key);
    if (existing) {
      return existing;
    }

    const pending = create().then((proxy) => {
      proxy.process.once('exit', () => ResticProxyPool.pool.delete(key));
      return proxy;
    });

    pending.catch(() => ResticProxyPool.pool.delete(key));

    ResticProxyPool.pool.set(key, pending);
    return pending;
  }

  @OnEvent(InternalEvent.ModuleConfigUpdated)
  async onModuleConfigUpdate({ throttle }: ModuleConfig) {
    ResticProxyPool.throttle = throttle ?? UNTHROTTLED;

    const running = await this.running();
    for (const proxy of running) {
      proxy.throttle(ResticProxyPool.throttle);
    }
  }

  async onApplicationShutdown() {
    const running = await this.running();
    await Promise.all(running.map((proxy) => proxy.stop()));
  }

  private async running(): Promise<ResticProxy[]> {
    const outcomes = await Promise.allSettled(ResticProxyPool.pool.values());
    return outcomes.filter((outcome) => outcome.status === 'fulfilled').map((outcome) => outcome.value);
  }
}
