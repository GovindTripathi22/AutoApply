export * from './types';
export * from './http';
export * from './normalize';
export * from './browserLauncher';
export * from './atsConnectors';
export * from './aggregatorConnectors';
export * from './browserConnectors';
export * from './careerWatcher';
export * from './alertIngestion';

import {
  AdzunaConnector,
  ArbeitnowConnector,
  HnWhoIsHiringConnector,
  JoobleConnector,
  RemoteOkConnector,
  RemotiveConnector,
  WeWorkRemotelyConnector,
} from './aggregatorConnectors';
import { AlertIngestionConnector } from './alertIngestion';
import {
  AshbyConnector,
  GreenhouseConnector,
  LeverConnector,
  RecruiteeConnector,
  SmartRecruitersConnector,
  WorkableConnector,
} from './atsConnectors';
import { createBrowserConnectors, type BrowserScrapeFn } from './browserConnectors';
import { CareerPageWatcherConnector } from './careerWatcher';
import type { Connector } from './types';

export function createConnectorRegistry(options?: {
  browserScrapeFn?: BrowserScrapeFn;
}): Map<string, Connector> {
  const list: Connector[] = [
    new GreenhouseConnector(),
    new LeverConnector(),
    new AshbyConnector(),
    new WorkableConnector(),
    new SmartRecruitersConnector(),
    new RecruiteeConnector(),
    new CareerPageWatcherConnector(),
    new RemoteOkConnector(),
    new RemotiveConnector(),
    new WeWorkRemotelyConnector(),
    new HnWhoIsHiringConnector(),
    new ArbeitnowConnector(),
    new AdzunaConnector(),
    new JoobleConnector(),
    new AlertIngestionConnector(),
    ...createBrowserConnectors(options?.browserScrapeFn),
  ];

  const registry = new Map<string, Connector>();
  for (const conn of list) {
    registry.set(conn.id, conn);
  }
  return registry;
}
