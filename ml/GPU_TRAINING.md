# Training the equipment detector on a GPU laptop

Goal: a detector that reliably finds **ceiling fans, tube lights and bulbs** in a complaint photo. The service only reports a class when its
test score (mAP50) is at least **0.60**. On the CPU laptop the best result so far was fan 0.82, tube light 0.70, bulb 0.13 (bulb is still silent).

## 1. Set up the GPU laptop (once)

Open PowerShell in the `ml` folder of the project copy on that laptop:

```powershell
pip install uv
uv venv --python 3.12 .venv
.venv\Scripts\activate
uv pip install torch torchvision --index-url https://download.pytorch.org/whl/cu121
uv pip install -r requirements.txt
python -c "import torch; print(torch.cuda.is_available(), torch.cuda.get_device_name(0))"
```

The last line must print `True` and the name of the NVIDIA card. If it prints `False`, update the NVIDIA driver (CUDA 12.1 needs driver 530 or newer).
If a package in `requirements.txt` has no build for Python 3.12, loosen that one version on that laptop only (for example `numpy==2.5.4` to `numpy`).

## 2. What to copy to that laptop

The whole project folder is simplest. At minimum:

- `ml\` (scripts), `ML_Dataset\` including these four folders: `ceilFan200.v1i.yolov8`, `appliances.v1i.yolov8`, `light tube.v1i.yolov8`, and `sdnet_sample`
  (the last one only supplies concrete "no object" pictures).
- Not needed: `node_modules`, `data`, `dist`, `Models`.

## 3. Train (one command)

From the **project root** (the folder that contains `ml` and `ML_Dataset`), with the `.venv` active:

```powershell
powershell -ExecutionPolicy Bypass -File ml\gpu_train_objects.ps1
```

It does the following, in order:

1. checks that PyTorch can see the GPU (stops if not);
2. builds a **full-size** dataset in `ML_Dataset\objects_full` from the three Roboflow downloads (about 1,370 pictures, split by source photo so no photo is in two splits);
3. trains three candidates with strong augmentation, up to 150 epochs, stopping early after 30 epochs without improvement:
   `yolov8s` at 640 px, `yolov8m` at 640 px, `yolov8s` at 960 px (bulbs and tube lights are small in the picture);
4. prints a table that compares them with the detector currently in `ml\models` and names the best one.

Roughly 10 to 40 minutes per candidate on a laptop GPU. Nothing in `ml\models` is overwritten; the candidates go to `ml\models\candidates\<name>\`.

## 4. Bring the result back

Copy the folder `ml\models\candidates` (three folders, about 20 to 60 MB each) to the USB drive and tell Claude on the main laptop.
It will check the scores and the false-alarm test (`ml\eval_objects.py`) before installing anything.

## 5. If bulbs are still below 0.60

A model cannot learn what it has hardly seen. The data has about 280 bulb boxes in training and only 55 in the test split.

- Take 100 to 200 photos of **bulbs and tube lights in real classrooms** (on and off, near and far, from below), label them in Roboflow as `bulb` and `tube_light`, export as **YOLOv8**, and add the download folder to the `make_object_dataset.py` command in `gpu_train_objects.ps1`.
- Photos from your own campus matter most: the app will be used on photos like those.
- The old three-class results look better than they are when the same room appears in training and test, so keep taking test photos from rooms that are not in the training set.

## 6. Honest limits

- A detector finds objects; it cannot tell that a fan is broken or a bulb is blown. The report text and the safety rules still decide the severity.
- The test split is small. Treat scores as indicative, and check the false-alarm test before trusting a new detector.
