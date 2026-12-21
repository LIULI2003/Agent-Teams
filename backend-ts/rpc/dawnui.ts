import {
  dawnuiGet,
  dawnuiGetMany,
  dawnuiList,
  dawnuiMetadata,
  dawnuiRecommend,
  dawnuiRuntime,
  dawnuiSearch,
} from '../capability/dawnui.ts'

type Row = Record<string, unknown>

export function createDawnuiRpc() {
  return {
    dawnuiCatalog: () => dawnuiMetadata(),
    dawnuiList: (body: Row) => dawnuiList(body),
    dawnuiSearch: (body: Row) => dawnuiSearch(body),
    dawnuiGet: (body: Row) => dawnuiGet(body),
    dawnuiGetMany: (body: Row) => dawnuiGetMany(body),
    dawnuiRuntime: (body: Row) => dawnuiRuntime(body),
    dawnuiRecommend: (body: Row) => dawnuiRecommend(body),
  }
}
