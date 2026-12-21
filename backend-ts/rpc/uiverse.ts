import {
  uiverseGet,
  uiverseGetMany,
  uiverseList,
  uiverseMetadata,
  uiverseRecommend,
  uiverseSearch,
} from '../capability/uiverse.ts'

type Row = Record<string, unknown>

export function createUiverseRpc() {
  return {
    uiverseCatalog: () => uiverseMetadata(),
    uiverseList: (body: Row) => uiverseList(body),
    uiverseSearch: (body: Row) => uiverseSearch(body),
    uiverseGet: (body: Row) => uiverseGet(body),
    uiverseGetMany: (body: Row) => uiverseGetMany(body),
    uiverseRecommend: (body: Row) => uiverseRecommend(body),
  }
}
