import { toCanvas } from './image.js';

// Opens the camera dialog and resolves with a canvas of the snapshot,
// or null if the person cancels. The stream is always stopped on the way out.
export function captureFromCamera(dialog) {
  const video = dialog.querySelector('video');
  const shutter = dialog.querySelector('[data-shutter]');
  const cancel = dialog.querySelector('[data-cancel]');
  const message = dialog.querySelector('[data-message]');

  return new Promise((resolve) => {
    let stream = null;
    let settled = false;

    const finish = (result) => {
      if (settled) return;
      settled = true;
      stream?.getTracks().forEach((t) => t.stop());
      video.srcObject = null;
      shutter.onclick = cancel.onclick = null;
      dialog.removeEventListener('close', onClose);
      if (dialog.open) dialog.close();
      resolve(result);
    };
    const onClose = () => finish(null);

    message.hidden = true;
    video.hidden = false;
    shutter.disabled = true;
    cancel.onclick = () => finish(null);
    dialog.addEventListener('close', onClose);
    dialog.showModal();

    const fail = (text) => {
      message.textContent = text;
      message.hidden = false;
      video.hidden = true;
    };

    if (!navigator.mediaDevices?.getUserMedia) {
      fail('This browser can only use the camera on a secure (https) page. Choose a photo instead.');
      return;
    }

    navigator.mediaDevices
      .getUserMedia({ video: { facingMode: 'user', width: { ideal: 1280 }, height: { ideal: 960 } }, audio: false })
      .then(async (s) => {
        if (settled) {
          s.getTracks().forEach((t) => t.stop());
          return;
        }
        stream = s;
        video.srcObject = s;
        await video.play();
        shutter.disabled = false;
        shutter.focus();
        shutter.onclick = () => finish(toCanvas(video, video.videoWidth, video.videoHeight, true));
      })
      .catch((err) => {
        fail(
          err?.name === 'NotAllowedError'
            ? 'Camera access is blocked. Allow it in your browser’s site settings, or choose a photo instead.'
            : 'No camera was found. Choose a photo instead.',
        );
      });
  });
}
