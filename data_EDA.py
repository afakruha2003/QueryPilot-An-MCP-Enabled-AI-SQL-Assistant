
import pandas as pd
import numpy as np

# ==========================================
# 1. Load Dataset
# ==========================================

file_path = "Online Retail.xlsx"

df = pd.read_excel(file_path)

print("=" * 60)
print("1. DATASET OVERVIEW")
print("=" * 60)

print("Shape:", df.shape)
print("Rows:", len(df))
print("Columns:", len(df.columns))

print("\nColumn Names:")
print(df.columns.tolist())


# ==========================================
# 2. Data Types
# ==========================================

print("\n" + "=" * 60)
print("2. DATA TYPES")
print("=" * 60)

print(df.dtypes)


# ==========================================
# 3. First and Last Rows
# ==========================================

print("\n" + "=" * 60)
print("3. FIRST 5 ROWS")
print("=" * 60)

print(df.head())

print("\nLAST 5 ROWS:")
print(df.tail())


# ==========================================
# 4. Missing Values
# ==========================================

print("\n" + "=" * 60)
print("4. MISSING VALUES")
print("=" * 60)

missing = pd.DataFrame({
    "Missing_Count": df.isnull().sum(),
    "Missing_Percentage": (df.isnull().mean() * 100).round(2)
})

print(missing)


# ==========================================
# 5. Duplicate Records
# ==========================================

print("\n" + "=" * 60)
print("5. DUPLICATES")
print("=" * 60)

print("Duplicate Rows:", df.duplicated().sum())


# ==========================================
# 6. Unique Values
# ==========================================

print("\n" + "=" * 60)
print("6. UNIQUE VALUES")
print("=" * 60)

for column in df.columns:
    print(f"{column}: {df[column].nunique()} unique values")


# ==========================================
# 7. Invoice Analysis
# ==========================================

print("\n" + "=" * 60)
print("7. INVOICE ANALYSIS")
print("=" * 60)

df["InvoiceNo"] = df["InvoiceNo"].astype(str).str.strip()

cancelled = df["InvoiceNo"].str.startswith("C", na=False)

print("Total Unique Invoices:", df["InvoiceNo"].nunique())
print("Cancellation Rows:", cancelled.sum())
print("Cancellation Invoices:", df.loc[cancelled, "InvoiceNo"].nunique())


# ==========================================
# 8. Quantity and Price Analysis
# ==========================================

print("\n" + "=" * 60)
print("8. QUANTITY AND PRICE ANALYSIS")
print("=" * 60)

print("Negative Quantities:", (df["Quantity"] < 0).sum())
print("Zero Quantities:", (df["Quantity"] == 0).sum())

print("Negative Prices:", (df["UnitPrice"] < 0).sum())
print("Zero Prices:", (df["UnitPrice"] == 0).sum())

print("\nQuantity Statistics:")
print(df["Quantity"].describe())

print("\nUnit Price Statistics:")
print(df["UnitPrice"].describe())


# ==========================================
# 9. Customer Analysis
# ==========================================

print("\n" + "=" * 60)
print("9. CUSTOMER ANALYSIS")
print("=" * 60)

print("Unique Customers:", df["CustomerID"].nunique())
print("Missing Customer IDs:", df["CustomerID"].isnull().sum())


# ==========================================
# 10. Product Analysis
# ==========================================

print("\n" + "=" * 60)
print("10. PRODUCT ANALYSIS")
print("=" * 60)

print("Unique Stock Codes:", df["StockCode"].nunique())
print("Missing Descriptions:", df["Description"].isnull().sum())

# Check whether one product has multiple descriptions
description_counts = (
    df.groupby("StockCode")["Description"]
      .nunique()
      .sort_values(ascending=False)
)

print("\nProducts with Multiple Descriptions:")
print(description_counts[description_counts > 1].head(10))


# ==========================================
# 11. Country Analysis
# ==========================================

print("\n" + "=" * 60)
print("11. COUNTRY ANALYSIS")
print("=" * 60)

print("Unique Countries:", df["Country"].nunique())

print("\nTop 10 Countries by Transaction Rows:")
print(df["Country"].value_counts().head(10))


# ==========================================
# 12. Date Analysis
# ==========================================

print("\n" + "=" * 60)
print("12. DATE ANALYSIS")
print("=" * 60)

df["InvoiceDate"] = pd.to_datetime(df["InvoiceDate"])

print("Earliest Date:", df["InvoiceDate"].min())
print("Latest Date:", df["InvoiceDate"].max())


# ==========================================
# 13. Preliminary Sales Analysis
# ==========================================

print("\n" + "=" * 60)
print("13. PRELIMINARY SALES ANALYSIS")
print("=" * 60)

df["LineAmount"] = df["Quantity"] * df["UnitPrice"]

print("Total Line Amount:", df["LineAmount"].sum())

print("Positive Line Amount:",
      df.loc[df["LineAmount"] > 0, "LineAmount"].sum())

print("Negative Line Amount:",
      df.loc[df["LineAmount"] < 0, "LineAmount"].sum())


# ==========================================
# 14. Summary
# ==========================================

print("\n" + "=" * 60)
print("EDA COMPLETED")
print("=" * 60)

print("Dataset exploration finished successfully!")




# ============================================================
# 14. ADDITIONAL DATA VALIDATION BEFORE DATABASE DESIGN
# ============================================================

print("\n" + "=" * 60)
print("14. INVOICE CONSISTENCY CHECK")
print("=" * 60)

invoice_check = df.groupby("InvoiceNo").agg(
    customer_count=("CustomerID", "nunique"),
    date_count=("InvoiceDate", "nunique"),
    country_count=("Country", "nunique")
)

print("Invoices with multiple customers:",
      (invoice_check["customer_count"] > 1).sum())

print("Invoices with multiple dates:",
      (invoice_check["date_count"] > 1).sum())

print("Invoices with multiple countries:",
      (invoice_check["country_count"] > 1).sum())


print("\n" + "=" * 60)
print("15. PRODUCT DESCRIPTION CHECK")
print("=" * 60)

product_descriptions = (
    df.groupby("StockCode")["Description"]
    .nunique(dropna=True)
)

print("Stock codes with multiple descriptions:",
      (product_descriptions > 1).sum())

print("\nExamples:")
print(product_descriptions[product_descriptions > 1].head(15))


print("\n" + "=" * 60)
print("16. DUPLICATE ROW INSPECTION")
print("=" * 60)

duplicates = df[df.duplicated(keep=False)]

print("Rows involved in duplicates:", len(duplicates))

print("\nSample duplicate records:")
print(duplicates.sort_values(
    by=["InvoiceNo", "StockCode", "InvoiceDate"]
).head(10).to_string(index=False))


print("\n" + "=" * 60)
print("17. NULL CUSTOMER DISTRIBUTION")
print("=" * 60)

print(
    df.groupby(df["CustomerID"].isna())
    .agg(
        rows=("InvoiceNo", "size"),
        invoices=("InvoiceNo", "nunique")
    )
)


print("\nADDITIONAL VALIDATION COMPLETED")
