# Trains the equipment detector on a GPU laptop. Run from the PROJECT ROOT (the folder that contains ml\ and ML_Dataset\)
# with the GPU virtual environment active:   powershell -ExecutionPolicy Bypass -File ml\gpu_train_objects.ps1
# Output: ml\models\candidates\<name>\object_detector.pt + object_metrics.json, then a comparison table. Nothing in ml\models is overwritten.
$ErrorActionPreference = "Stop"
python -c "import torch,sys; sys.exit(0 if torch.cuda.is_available() else 1)"
if ($LASTEXITCODE -ne 0) { throw "PyTorch cannot see an NVIDIA GPU (torch.cuda.is_available() is False). Install the CUDA build of torch first." }
python -c "import torch; print('GPU:', torch.cuda.get_device_name(0))"

$d = "ML_Dataset"
foreach ($f in "ceilFan200.v1i.yolov8", "appliances.v1i.yolov8", "light tube.v1i.yolov8") { if (-not (Test-Path "$d\$f")) { throw "Missing $d\$f (the Roboflow download folders must be in ML_Dataset)." } }

# 1. Full-size dataset (no shrinking) in its own folder, so the small ML_Dataset\objects used on the CPU laptop is not touched.
python ml\make_object_dataset.py "$d\ceilFan200.v1i.yolov8" "$d\appliances.v1i.yolov8" "$d\light tube.v1i.yolov8" `
    --rename ceiling-fan=fan fluorescent-light=tube_light bulb_on=bulb bulb_off=bulb fan_on=fan fan_off=fan tubelight_on=tube_light tubelight_off=tube_light `
    --out "$d\objects_full"
$yaml = "$d\objects_full\data.yaml"

# 2. Three candidates: small and medium model at 640 px, and the small model at 960 px (bulbs and tube lights are small in the picture).
$runs = @(
    @{ name = "yolov8s_640"; model = "yolov8s.pt"; imgsz = 640 },
    @{ name = "yolov8m_640"; model = "yolov8m.pt"; imgsz = 640 },
    @{ name = "yolov8s_960"; model = "yolov8s.pt"; imgsz = 960 }
)
foreach ($r in $runs) {
    Write-Host "=== training $($r.name) ==="
    python ml\train_objects.py --model $r.model --imgsz $r.imgsz --epochs 150 --batch -1 --patience 30 --strong-aug --data $yaml --out "ml\models\candidates\$($r.name)" --name "gpu_$($r.name)"
}

# 3. Compare with the detector currently in use.
python ml\pick_best_detector.py ml\models ml\models\candidates\yolov8s_640 ml\models\candidates\yolov8m_640 ml\models\candidates\yolov8s_960
Write-Host "`nCopy the folder ml\models\candidates to the other laptop (or USB). Do not copy it over ml\models yourself: the importer will check it first."
