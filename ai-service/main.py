"""Smart Campus AI proctoring service (separate process; the API never runs models in-process).
POST /analyze {image: base64 jpeg} -> {faces, face_confidence, centered, phone:{detected,confidence}}
Results are EVIDENCE for human review, not proof of cheating."""
import base64, os
import cv2, numpy as np
import mediapipe as mp
from fastapi import FastAPI, Header, HTTPException
from pydantic import BaseModel
from ultralytics import YOLO

TOKEN = os.getenv("AI_SERVICE_TOKEN", "")
PHONE_CONF = float(os.getenv("PHONE_CONF", "0.68"))
app = FastAPI(title="Proctoring AI")
face_det = mp.solutions.face_detection.FaceDetection(model_selection=0, min_detection_confidence=0.5)
yolo = YOLO(os.getenv("YOLO_WEIGHTS", "yolov8n.pt"))  # COCO class 67 = "cell phone"

class Frame(BaseModel):
    image: str

def decode(b64: str) -> np.ndarray:
    try:
        arr = np.frombuffer(base64.b64decode(b64.split(",")[-1]), np.uint8)
        img = cv2.imdecode(arr, cv2.IMREAD_COLOR)
        if img is None: raise ValueError
        return img
    except Exception:
        raise HTTPException(400, "invalid image")

@app.get("/health")
def health(): return {"status": "ok"}

@app.post("/analyze")
def analyze(f: Frame, authorization: str = Header(default="")):
    if TOKEN and authorization != f"Bearer {TOKEN}":
        raise HTTPException(401, "unauthorized")
    img = decode(f.image)
    rgb = cv2.cvtColor(img, cv2.COLOR_BGR2RGB)
    res = face_det.process(rgb)
    dets = res.detections or []
    centered = True
    if len(dets) == 1:
        bb = dets[0].location_data.relative_bounding_box
        cx = bb.xmin + bb.width / 2
        centered = 0.2 < cx < 0.8
    phone_conf = 0.0
    for r in yolo.predict(img, classes=[67], conf=0.25, verbose=False):
        for b in r.boxes:
            phone_conf = max(phone_conf, float(b.conf))
    return {
        "faces": len(dets),
        "face_confidence": max([d.score[0] for d in dets], default=0.0),
        "centered": centered,
        "phone": {"detected": phone_conf >= PHONE_CONF, "confidence": round(phone_conf, 3)},
    }
