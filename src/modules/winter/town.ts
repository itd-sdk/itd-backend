// The town of the winter game: its zones and the ways between them, as the game client defines them
// (connection-*.js of /newyear/play/). The server keeps players inside a zone and moves them through these exits.

export type Point = { x: number; y: number }
export type Zone = { w: number; h: number; spawn: Point; indoor: boolean }
export type Exit = {
  zone: string
  to: string
  at: Point
  rect: { x: number; y: number; w: number; h: number }
  kind?: string
}

export const ZONES: Record<string, Zone> = {
  plaza: { w: 1536, h: 1024, spawn: { x: 730, y: 590 }, indoor: false },
  yard: { w: 896, h: 640, spawn: { x: 840, y: 336 }, indoor: false },
  quay: { w: 1792, h: 640, spawn: { x: 400, y: 60 }, indoor: false },
  ravine: { w: 640, h: 896, spawn: { x: 60, y: 748 }, indoor: false },
  cape: { w: 1280, h: 1024, spawn: { x: 60, y: 448 }, indoor: false },
  hill: { w: 1152, h: 1280, spawn: { x: 576, y: 1220 }, indoor: false },
  lake: { w: 1152, h: 768, spawn: { x: 60, y: 384 }, indoor: false },
  lane: { w: 1088, h: 704, spawn: { x: 980, y: 60 }, indoor: false },
  glade: { w: 640, h: 560, spawn: { x: 44, y: 336 }, indoor: false },
  cube: { w: 224, h: 192, spawn: { x: 112, y: 150 }, indoor: true },
  post: { w: 224, h: 160, spawn: { x: 112, y: 124 }, indoor: true },
  museum: { w: 320, h: 224, spawn: { x: 160, y: 188 }, indoor: true },
  workshop: { w: 192, h: 160, spawn: { x: 96, y: 124 }, indoor: true }
}

export const EXITS: Exit[] = [
  {
    zone: 'plaza',
    to: 'yard',
    at: { x: 856, y: 336 },
    rect: { x: 0, y: 260, w: 12, h: 70 }
  },
  {
    zone: 'yard',
    to: 'plaza',
    at: { x: 40, y: 295 },
    rect: { x: 884, y: 288, w: 12, h: 96 }
  },
  {
    zone: 'plaza',
    to: 'lake',
    at: { x: 40, y: 384 },
    rect: { x: 1524, y: 800, w: 12, h: 80 }
  },
  {
    zone: 'lake',
    to: 'plaza',
    at: { x: 1496, y: 840 },
    rect: { x: 0, y: 336, w: 12, h: 96 }
  },
  {
    zone: 'plaza',
    to: 'quay',
    at: { x: 400, y: 56 },
    rect: { x: 678, y: 1012, w: 80, h: 12 }
  },
  {
    zone: 'quay',
    to: 'plaza',
    at: { x: 718, y: 984 },
    rect: { x: 352, y: 0, w: 96, h: 12 }
  },
  {
    zone: 'plaza',
    to: 'hill',
    at: { x: 576, y: 1240 },
    rect: { x: 1215, y: 0, w: 80, h: 12 }
  },
  {
    zone: 'hill',
    to: 'plaza',
    at: { x: 1255, y: 56 },
    rect: { x: 528, y: 1268, w: 96, h: 12 }
  },
  {
    zone: 'plaza',
    to: 'hill',
    at: { x: 264, y: 330 },
    rect: { x: 310, y: 216, w: 48, h: 18 },
    kind: 'lift'
  },
  {
    zone: 'hill',
    to: 'plaza',
    at: { x: 334, y: 236 },
    rect: { x: 232, y: 288, w: 64, h: 32 },
    kind: 'lift'
  },
  {
    zone: 'quay',
    to: 'ravine',
    at: { x: 40, y: 748 },
    rect: { x: 1780, y: 160, w: 12, h: 96 }
  },
  {
    zone: 'ravine',
    to: 'quay',
    at: { x: 1752, y: 208 },
    rect: { x: 0, y: 700, w: 12, h: 96 }
  },
  {
    zone: 'ravine',
    to: 'cape',
    at: { x: 40, y: 448 },
    rect: { x: 628, y: 252, w: 12, h: 96 }
  },
  {
    zone: 'cape',
    to: 'ravine',
    at: { x: 600, y: 300 },
    rect: { x: 0, y: 400, w: 12, h: 96 }
  },
  {
    zone: 'cape',
    to: 'hill',
    at: { x: 1112, y: 948 },
    rect: { x: 160, y: 0, w: 96, h: 12 }
  },
  {
    zone: 'hill',
    to: 'cape',
    at: { x: 208, y: 56 },
    rect: { x: 1140, y: 900, w: 12, h: 96 }
  },
  {
    zone: 'yard',
    to: 'lane',
    at: { x: 980, y: 56 },
    rect: { x: 198, y: 628, w: 96, h: 12 }
  },
  {
    zone: 'lane',
    to: 'yard',
    at: { x: 246, y: 600 },
    rect: { x: 932, y: 0, w: 96, h: 12 }
  },
  {
    zone: 'yard',
    to: 'cube',
    at: { x: 112, y: 160 },
    rect: { x: 479, y: 356, w: 32, h: 16 },
    kind: 'door'
  },
  {
    zone: 'cube',
    to: 'yard',
    at: { x: 495, y: 388 },
    rect: { x: 96, y: 176, w: 32, h: 16 },
    kind: 'door'
  },
  {
    zone: 'plaza',
    to: 'post',
    at: { x: 112, y: 128 },
    rect: { x: 132, y: 222, w: 32, h: 16 },
    kind: 'door'
  },
  {
    zone: 'post',
    to: 'plaza',
    at: { x: 148, y: 250 },
    rect: { x: 96, y: 144, w: 32, h: 16 },
    kind: 'door'
  },
  {
    zone: 'plaza',
    to: 'museum',
    at: { x: 160, y: 192 },
    rect: { x: 714, y: 298, w: 32, h: 16 },
    kind: 'door'
  },
  {
    zone: 'museum',
    to: 'plaza',
    at: { x: 730, y: 328 },
    rect: { x: 144, y: 208, w: 32, h: 16 },
    kind: 'door'
  },
  {
    zone: 'plaza',
    to: 'workshop',
    at: { x: 96, y: 128 },
    rect: { x: 1033, y: 404, w: 32, h: 16 },
    kind: 'door'
  },
  {
    zone: 'workshop',
    to: 'plaza',
    at: { x: 1049, y: 430 },
    rect: { x: 80, y: 144, w: 32, h: 16 },
    kind: 'door'
  },
  {
    zone: 'quay',
    to: 'cape',
    at: { x: 40, y: 892 },
    rect: { x: 1160, y: 480, w: 10, h: 24 }
  },
  {
    zone: 'cape',
    to: 'quay',
    at: { x: 1146, y: 492 },
    rect: { x: 0, y: 878, w: 12, h: 36 }
  },
  {
    zone: 'hill',
    to: 'glade',
    at: { x: 44, y: 336 },
    rect: { x: 1140, y: 228, w: 12, h: 64 }
  },
  {
    zone: 'glade',
    to: 'hill',
    at: { x: 1112, y: 260 },
    rect: { x: 0, y: 304, w: 12, h: 64 }
  }
]
