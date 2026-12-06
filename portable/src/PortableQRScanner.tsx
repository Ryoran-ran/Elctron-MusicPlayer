import { useEffect, useRef, useState, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import { Camera, RotateCw, X } from 'lucide-react'
import jsQR from 'jsqr'
import { normalizePortableRegistration } from '../../shared/portable'
import { PortableQRPhoto } from './PortableQRPhoto'

function cameraError(error: unknown) {
  const name = error instanceof DOMException ? error.name : ''
  if (name === 'NotAllowedError' || name === 'SecurityError')
    return 'カメラを利用できません。カメラの許可を確認するか、接続用URLを貼り付けてください。'
  if (name === 'NotFoundError')
    return 'カメラが見つかりません。接続用URLの貼り付けでも登録できます。'
  if (name === 'NotReadableError')
    return 'カメラを開始できません。他のカメラアプリを閉じて、もう一度お試しください。'
  return 'カメラを開始できませんでした。再試行するか、接続用URLを貼り付けてください。'
}

export function PortableQRScanner({
  onRead,
  onClose,
  onPaste,
  returnFocusRef,
  connectionInputRef,
  nameInputRef,
}: {
  onRead: (connection: string) => void
  onClose: () => void
  onPaste: () => void
  returnFocusRef: RefObject<HTMLButtonElement | null>
  connectionInputRef: RefObject<HTMLInputElement | null>
  nameInputRef: RefObject<HTMLInputElement | null>
}) {
  const stopCamera = useRef<() => void>(() => {})
  const exit = useRef<'close' | 'read' | 'paste'>('close')
  const dialog = useRef<HTMLDialogElement>(null)
  const video = useRef<HTMLVideoElement>(null)
  const [attempt, setAttempt] = useState(0)
  const [photoBusy, setPhotoBusy] = useState(false)
  const [status, setStatus] = useState<
    'opening' | 'scanning' | 'paused' | 'error'
  >('opening')
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    const element = dialog.current!
    element.showModal()
    return () => {
      element.close()
      const target =
        exit.current === 'read'
          ? nameInputRef
          : exit.current === 'paste'
            ? connectionInputRef
            : returnFocusRef
      target.current?.focus({ preventScroll: exit.current === 'close' })
    }
  }, [returnFocusRef, connectionInputRef, nameInputRef])
  useEffect(() => {
    const preview = video.current!
    let active = true
    let suspended = false
    let stream: MediaStream | null = null
    let timer: ReturnType<typeof setTimeout> | undefined
    let lastInvalid = ''
    const canvas = document.createElement('canvas')
    const context = canvas.getContext('2d', { willReadFrequently: true })
    const stop = () => {
      clearTimeout(timer)
      preview.pause()
      preview.srcObject = null
      stream?.getTracks().forEach((track) => {
        track.removeEventListener('ended', suspend)
        track.stop()
      })
      stream = null
    }
    const suspend = () => {
      suspended = true
      stop()
      if (active) setStatus('paused')
    }
    stopCamera.current = suspend
    const visibility = () => {
      if (document.hidden) suspend()
    }
    const scan = () => {
      if (!active || suspended) return
      try {
        if (preview.readyState >= 2 && preview.videoWidth && context) {
          const scale = Math.min(
            1,
            640 / Math.max(preview.videoWidth, preview.videoHeight),
          )
          canvas.width = Math.max(1, Math.round(preview.videoWidth * scale))
          canvas.height = Math.max(1, Math.round(preview.videoHeight * scale))
          context.drawImage(preview, 0, 0, canvas.width, canvas.height)
          const image = context.getImageData(0, 0, canvas.width, canvas.height)
          const result = jsQR(image.data, image.width, image.height)
          if (result?.data) {
            try {
              const connection = normalizePortableRegistration(result.data)
              active = false
              exit.current = 'read'
              stop()
              onRead(connection)
              return
            } catch {
              // Keep looking for the PC's code without repeating error announcements.
              if (lastInvalid !== result.data) {
                lastInvalid = result.data
                setError(
                  '接続用QRコードではありません。PCの「端末接続」に表示したQRコードを読み取ってください。',
                )
              }
            }
          }
        }
      } catch {
        stop()
        setStatus('error')
        setError(
          'カメラの映像を読み取れませんでした。再試行するか、接続用URLを貼り付けてください。',
        )
        return
      }
      timer = setTimeout(scan, 250)
    }
    const start = async () => {
      if (!window.isSecureContext) {
        setStatus('error')
        setError(
          'カメラで読み取るにはHTTPSの画面を使用してください。接続用URLの貼り付けでも登録できます。',
        )
        return
      }
      if (!navigator.mediaDevices?.getUserMedia || !context) {
        setStatus('error')
        setError(
          'このブラウザーではカメラを利用できません。接続用URLを貼り付けてください。',
        )
        return
      }
      try {
        const captured = await navigator.mediaDevices.getUserMedia({
          audio: false,
          video: {
            facingMode: { ideal: 'environment' },
            width: { ideal: 1280 },
            height: { ideal: 720 },
          },
        })
        if (!active || suspended || document.hidden) {
          captured.getTracks().forEach((track) => track.stop())
          if (active) setStatus('paused')
          return
        }
        stream = captured
        for (const track of stream.getVideoTracks())
          track.addEventListener('ended', suspend)
        preview.srcObject = stream
        await preview.play()
        if (!active || suspended) {
          stop()
          return
        }
        setStatus('scanning')
        scan()
      } catch (failure) {
        if (!active || suspended) return
        stop()
        setStatus('error')
        setError(cameraError(failure))
      }
    }
    document.addEventListener('visibilitychange', visibility)
    window.addEventListener('pagehide', suspend)
    void start()
    return () => {
      active = false
      stop()
      stopCamera.current = () => {}
      document.removeEventListener('visibilitychange', visibility)
      window.removeEventListener('pagehide', suspend)
    }
  }, [attempt, onRead])
  return createPortal(
    <dialog
      ref={dialog}
      className="portable-qr-scanner"
      aria-labelledby="portable-qr-title"
      onCancel={(event) => {
        event.preventDefault()
        onClose()
      }}
    >
      <header>
        <h2 id="portable-qr-title">
          <Camera size={21} />
          QRコードを読み取る
        </h2>
        <button
          type="button"
          className="remote-icon"
          aria-label="QR読み取りを閉じる"
          onClick={onClose}
          autoFocus
        >
          <X size={21} />
        </button>
      </header>
      <div className="portable-qr-body">
        <p>PCの「端末接続」に表示したQRコードを映してください。</p>
        <div
          className="portable-qr-preview"
          hidden={status === 'error' || status === 'paused'}
        >
          <video
            ref={video}
            playsInline
            muted
            aria-label="QR読み取り用カメラ"
          />
        </div>
        <p role="status">
          {status === 'opening'
            ? 'カメラの開始を待っています…'
            : status === 'scanning'
              ? '読み取った後、端末名を確認して登録します。'
              : status === 'paused'
                ? 'カメラを停止しました。再開する場合は下のボタンを押してください。'
                : ''}
        </p>
        {error && (
          <p className="remote-error" role="alert">
            {error}
          </p>
        )}
      </div>
      <footer>
        <PortableQRPhoto
          onBusyChange={setPhotoBusy}
          onChoose={() => stopCamera.current()}
          onRead={(connection) => {
            exit.current = 'read'
            stopCamera.current()
            onRead(connection)
          }}
        />
        {(status === 'error' || status === 'paused') && (
          <button
            type="button"
            disabled={photoBusy}
            onClick={() => {
              setError(null)
              setStatus('opening')
              setAttempt((value) => value + 1)
            }}
          >
            <RotateCw size={17} />
            {status === 'paused' ? 'カメラを再開' : 'もう一度試す'}
          </button>
        )}
        <button
          type="button"
          onClick={() => {
            exit.current = 'paste'
            onPaste()
          }}
        >
          URLを入力する
        </button>
      </footer>
    </dialog>,
    document.body,
  )
}
