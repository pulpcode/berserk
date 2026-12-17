import { createContext } from 'react';
import type { AnnotationRef } from '../../contracts/annotations';
import type { BasemapView } from '../../contracts/map';
import type { MapReference } from './evidence';

export interface MapSnapshot {
  camera?: {
    center: [number, number];
    zoom: number;
    bearing: number;
    pitch: number;
  };
  basemap?: BasemapView;
  situation?: {
    source: string;
    area: string;
    all: boolean;
    sourceVisible: boolean;
    layers: string[];
    selected: string;
    initial?: MapReference;
    panelOpen: boolean;
  };
  annotations?: {
    referenceRefs: AnnotationRef[];
    visible: Record<string, string[]>;
    isolateSnapshot?: { label: string; visible: Record<string, string[]>; sourceVisible: boolean };
    target: string;
    picked?: { group: string; layerId: string; objectId: string };
    toolsOpen: boolean;
    panel?: 'layers' | 'management';
    treeFilter: string;
  };
}

export interface MapTransfer {
  initial?: MapSnapshot;
  update: (patch: Partial<MapSnapshot>) => void;
  edit: (dirty: boolean, pending: boolean) => void;
  ready?: () => void;
}

// Only the conversation map participates. Other map entry points have no transfer owner.
export const MapTransferContext = createContext<MapTransfer | null>(null);
