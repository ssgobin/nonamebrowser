import type { IpcMainInvokeEvent, WebContents, WebFrameMain } from 'electron'
import { matchesInternalDocument, type InternalDocument } from '../../shared/internal-ui'

type SenderFrame = Pick<
  WebFrameMain,
  'isDestroyed' | 'detached' | 'processId' | 'routingId' | 'origin' | 'url'
>
type SenderContents = Pick<WebContents, 'isDestroyed' | 'isCrashed'> & { mainFrame: SenderFrame }
type IpcSender = Pick<IpcMainInvokeEvent, 'processId' | 'frameId'> & {
  sender: SenderContents
  senderFrame: SenderFrame | null
}

export function createIpcSenderPolicy() {
  const registered = new WeakMap<SenderContents, InternalDocument>()

  function register(contents: SenderContents, document: InternalDocument): () => void {
    registered.set(contents, document)
    return () => {
      registered.delete(contents)
    }
  }

  function accepts(event: IpcSender): boolean {
    try {
      const { sender, senderFrame } = event
      const expected = registered.get(sender)

      return (
        expected !== undefined &&
        !sender.isDestroyed() &&
        !sender.isCrashed() &&
        senderFrame !== null &&
        !senderFrame.isDestroyed() &&
        !senderFrame.detached &&
        senderFrame === sender.mainFrame &&
        senderFrame.processId === event.processId &&
        senderFrame.routingId === event.frameId &&
        matchesInternalDocument(senderFrame.origin, senderFrame.url, expected)
      )
    } catch {
      // Electron pode invalidar o frame antes que suas propriedades sejam lidas.
      return false
    }
  }

  return { register, accepts }
}
