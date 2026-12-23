from pathlib import Path

import numpy as np
import snowy
from scipy import ndimage

folder = Path(__file__).parent

image = snowy.load(str(folder / "cello.png"))[:, :, :3]
image = snowy.resize(image, 1200, 1800)

saturation = image.max(axis=2) - image.min(axis=2)
mask = (saturation > 0.15) | (image.max(axis=2) < 0.2)
mask = ndimage.binary_closing(mask, iterations=4)
mask = ndimage.gaussian_filter(mask.astype(float), 3) > 0.5
labels, _ = ndimage.label(mask)
mask = labels == np.bincount(labels.flat)[1:].argmax() + 1
mask = ndimage.binary_fill_holes(mask)[:, :, np.newaxis]

sdf = snowy.generate_sdf(mask)
encoded = 128 + 5 * np.sign(sdf) * np.sqrt(np.abs(sdf))

snowy.export(mask.astype(float), str(folder / "cello_silhouette.png"), delinearize=False)
snowy.export(np.clip(encoded / 255, 0, 1), str(folder / "cello_sdf.png"), delinearize=False)
