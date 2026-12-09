"""Train the text model: category and severity from a complaint's title + description.

Run:  ml\\.venv\\Scripts\\python.exe ml\\train_text.py
Reads  ML_Dataset/complaints.csv (+ verified corrections in ML_Dataset/feedback_log.csv when present)
Saves  ml/models/text_model.joblib and ml/models/text_metrics.json

Honest evaluation: rows are split by TEMPLATE (object + problem wording), so the test set contains wordings the model never saw in
training. The final model is then refitted on all the data. Because the starter data is synthetic, treat the numbers as an upper bound.
"""
import json, time
import joblib
import numpy as np
import pandas as pd
from sklearn.feature_extraction.text import TfidfVectorizer
from sklearn.linear_model import LogisticRegression
from sklearn.metrics import classification_report, confusion_matrix
from sklearn.model_selection import GroupShuffleSplit
from sklearn.pipeline import FeatureUnion
from common import COMPLAINTS_CSV, FEEDBACK_CSV, MODELS_DIR, CATEGORIES, SEVERITIES, two_level


def load_frame(include_feedback=True) -> pd.DataFrame:
    df = pd.read_csv(COMPLAINTS_CSV, keep_default_na=False)
    df["severity"] = df["severity"].map(two_level)      # the starter file still has three levels: Medium counts as Major
    if include_feedback and FEEDBACK_CSV.exists():
        fb = pd.read_csv(FEEDBACK_CSV, keep_default_na=False)
        fb["severity"] = fb["severity"].map(two_level)
        fb = fb[fb["category"].isin(CATEGORIES) & fb["severity"].isin(SEVERITIES)].copy()
        if len(fb):
            fb["source_template"] = "feedback|" + fb["complaint_id"].astype(str)
            fb["weight"] = 3.0  # a human-verified correction counts more than a synthetic row
            df = pd.concat([df, fb[[c for c in df.columns if c in fb.columns] + ["weight"]]], ignore_index=True)
    if "weight" not in df: df["weight"] = 1.0
    df["weight"] = pd.to_numeric(df["weight"], errors="coerce").fillna(1.0)
    return df


def text_of(df) -> list:
    return (df["title"].astype(str) + ". " + df["description"].astype(str)).str.lower().tolist()


def new_vectorizer():
    return FeatureUnion([("word", TfidfVectorizer(ngram_range=(1, 2), min_df=1, sublinear_tf=True)),
                         ("char", TfidfVectorizer(analyzer="char_wb", ngram_range=(3, 5), min_df=2, sublinear_tf=True))])


def fit(texts, cats, sevs, weights):
    vec = new_vectorizer(); X = vec.fit_transform(texts)
    cat = LogisticRegression(C=12, max_iter=3000, class_weight="balanced").fit(X, cats, sample_weight=weights)
    sev = LogisticRegression(C=12, max_iter=3000, class_weight="balanced").fit(X, sevs, sample_weight=weights)
    return vec, cat, sev


def train(df: pd.DataFrame, save=True) -> dict:
    texts = np.array(text_of(df), dtype=object); cats = df["category"].to_numpy(); sevs = df["severity"].to_numpy(); w = df["weight"].to_numpy()
    groups = df["source_template"].to_numpy()
    tr, te = next(GroupShuffleSplit(n_splits=1, test_size=0.2, random_state=42).split(texts, cats, groups))
    vec, cat, sev = fit(texts[tr].tolist(), cats[tr], sevs[tr], w[tr]); Xte = vec.transform(texts[te].tolist())
    cp, sp = cat.predict(Xte), sev.predict(Xte)
    wrong = float(np.mean(sevs[te] != sp))     # with two levels every severity mistake is Major <-> Minor
    metrics = {"rows": int(len(df)), "train_rows": int(len(tr)), "test_rows": int(len(te)), "split": "by template (unseen wordings in test)",
               "category_accuracy": round(float((cp == cats[te]).mean()), 4), "severity_accuracy": round(float((sp == sevs[te]).mean()), 4),
               "severity_major_vs_minor_confusions": round(wrong, 4),
               "category_report": classification_report(cats[te], cp, output_dict=True, zero_division=0),
               "severity_report": classification_report(sevs[te], sp, output_dict=True, zero_division=0),
               "severity_confusion": {"labels": SEVERITIES, "matrix": confusion_matrix(sevs[te], sp, labels=SEVERITIES).tolist()},
               "trained_at": time.strftime("%Y-%m-%d %H:%M:%S"), "data_note": "Starter data is synthetic; accuracy on real complaints will be lower."}
    if save:
        vec, cat, sev = fit(texts.tolist(), cats, sevs, w)  # final model learns from everything
        joblib.dump({"vectorizer": vec, "category": cat, "severity": sev, "metrics": metrics}, MODELS_DIR / "text_model.joblib")
        (MODELS_DIR / "text_metrics.json").write_text(json.dumps(metrics, indent=2))
    return metrics


if __name__ == "__main__":
    m = train(load_frame())
    print(f"rows {m['rows']} | held-out category accuracy {m['category_accuracy']:.3f} | held-out severity accuracy {m['severity_accuracy']:.3f}"
          f" | Major<->Minor confusions {m['severity_major_vs_minor_confusions']:.3f}")
    print("severity confusion (rows=true, cols=predicted)", m["severity_confusion"]["labels"]); [print(" ", r) for r in m["severity_confusion"]["matrix"]]
