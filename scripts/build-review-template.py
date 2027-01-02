"""Makes public/review-template.xlsx, the blank spreadsheet for adding many reviews at once.

Run it again after changing the columns here or in public/spreadsheet.js, which reads the headings:
    python3 scripts/build-review-template.py

The editing page fills in the "Restaurants" sheet when Jerberto downloads the file, so the list is
always the current one. It expects that sheet to be the third, with one sample row for the styles.
"""

from pathlib import Path

from openpyxl import Workbook
from openpyxl.styles import Alignment, Border, Font, PatternFill, Side
from openpyxl.worksheet.datavalidation import DataValidation

ROWS = 1001  # the last row that is set up for a review
LAST_RESTAURANT = 2000  # the editing page puts the real last row here
BROWN, CREAM, YELLOW = "3B1F14", "FFF6E8", "FFFBE0"

COLUMNS = [  # heading, width, kind, what Excel shows when a cell is chosen
    ("Restaurant", 58, "place", "Type part of the name and choose it from the list."),
    ("Jerberto's Rating (0 to 5)", 16, "score", "From 0 to 5, such as 4 or 4.5."),
    ("Burrito score (0 to 5)", 16, "score", "From 0 to 5, such as 4 or 4.5."),
    ("Rolled taco score (0 to 5)", 16, "score", "From 0 to 5, such as 4 or 4.5."),
    ("Price for both (dollars)", 16, "price", "What you paid for the burrito and the rolled tacos together."),
    ("Written review", 70, "text", "Up to 2,000 characters. Alt+Enter (Option+Return on a Mac) starts a new line."),
    ("Video link", 44, "link", "For an upright video, use its youtube.com/shorts/ link."),
]
EXAMPLES = [
    ("Example Taco Shop, 123 Main St, San Diego, CA 92101", 4.3, 4.5, 4.1, 18.5, "Crisp rolled tacos and a great red salsa.", None),
    ("Example Mexican Food, 45 Broadway, Chula Vista, CA 91910", 3.9, None, None, None, None, None),
]
STEPS = [
    "On the Reviews sheet, use one row for each restaurant. The yellow cells are yours to fill in.",
    "Choose the restaurant from the list in the first column, so its name and address match the site. In Numbers, copy it from the Restaurants sheet.",
    "Fill in what you have. An empty cell changes nothing on the site, so you can add a price or a video later.",
    "Save the file as an Excel file (.xlsx). In Google Sheets: File, Download, Microsoft Excel. In Numbers: File, Export To, Excel.",
    "On the editing page, press “Upload a spreadsheet” and choose the file. You see what will change before anything is saved.",
    "If a restaurant already has a review on the site, you can replace it or skip it.",
    "To take something off the site, such as a score, use Edit on the editing page.",
    "A restaurant that isn’t on the list has to be added on the editing page first. Then download a new template.",
]

font = lambda **options: Font(name="Arial", size=options.pop("size", 11), **options)
wrap = Alignment(vertical="top", wrap_text=True)
line = Border(*[Side(style="thin", color="E3D5C0")] * 4)
FORMATS = {"score": "0.0", "price": "$#,##0.00"}


def heading(cell, text):
    cell.value = text
    cell.font = font(bold=True, color=CREAM)
    cell.fill = PatternFill("solid", fgColor=BROWN)
    cell.alignment = Alignment(vertical="center", wrap_text=True)


book = Workbook()
reviews = book.active
reviews.title = "Reviews"
reviews.freeze_panes = "B2"
reviews.row_dimensions[1].height = 34
for column, (title, width, kind, hint) in enumerate(COLUMNS, 1):
    heading(reviews.cell(1, column), title)
    letter = reviews.cell(1, column).column_letter
    reviews.column_dimensions[letter].width = width
    for row in range(2, ROWS + 1):
        cell = reviews.cell(row, column)
        cell.font, cell.border, cell.alignment = font(), line, wrap
        cell.fill = PatternFill("solid", fgColor=YELLOW)
        cell.number_format = FORMATS.get(kind, "General")
    rule = {
        "place": dict(type="list", formula1=f"Restaurants!$A$2:$A${LAST_RESTAURANT}", errorStyle="warning",
                      error="That isn't on the Restaurants sheet, so the site may not find it."),
        "score": dict(type="decimal", operator="between", formula1="0", formula2="5", error="Use a number from 0 to 5."),
        "price": dict(type="decimal", operator="between", formula1="0.01", formula2="200", error="Use an amount up to 200 dollars."),
        "text": dict(type="textLength", operator="lessThanOrEqual", formula1="2000", error="Up to 2,000 characters."),
        "link": dict(type="textLength", operator="lessThanOrEqual", formula1="500", error="Up to 500 characters."),
    }[kind]
    check = DataValidation(allow_blank=True, showErrorMessage=True, showInputMessage=True, promptTitle=title.split(" (")[0], prompt=hint, **rule)
    check.add(f"{letter}2:{letter}{ROWS}")
    reviews.add_data_validation(check)
reviews.page_setup.orientation = "landscape"
reviews.page_setup.fitToHeight = 0
reviews.sheet_properties.pageSetUpPr.fitToPage = True

help_sheet = book.create_sheet("How to use")
help_sheet.sheet_view.showGridLines = False
help_sheet["A1"] = "Add many reviews at once"
help_sheet["A1"].font = font(bold=True, size=16, color=BROWN)
for number, step in enumerate(STEPS, 1):
    row = number + 2
    help_sheet.merge_cells(start_row=row, start_column=1, end_row=row, end_column=6)
    cell = help_sheet.cell(row, 1, f"{number}. {step}")
    cell.font, cell.alignment = font(), wrap
    help_sheet.row_dimensions[row].height = 32
first = len(STEPS) + 5
help_sheet.cell(first - 1, 1, "Example (these rows are never uploaded)").font = font(bold=True, color=BROWN)
for column, (title, width, kind, _) in enumerate(COLUMNS, 1):
    heading(help_sheet.cell(first, column), title)
    help_sheet.column_dimensions[help_sheet.cell(first, column).column_letter].width = min(width, 46)
    for row, example in enumerate(EXAMPLES, first + 1):
        cell = help_sheet.cell(row, column, example[column - 1])
        cell.font, cell.border, cell.alignment = font(italic=True), line, wrap
        cell.number_format = FORMATS.get(kind, "General")
help_sheet.row_dimensions[first].height = 34

listed = book.create_sheet("Restaurants")
listed.freeze_panes = "A2"
listed.row_dimensions[1].height = 24
for column, (title, width, sample) in enumerate([("Restaurant", 80, "Sample"), ("Already reviewed", 20, "Yes")], 1):
    heading(listed.cell(1, column), title)
    listed.cell(2, column, sample).font = font()
    listed.column_dimensions[listed.cell(1, column).column_letter].width = width

book.save(Path(__file__).parent.parent / "public" / "review-template.xlsx")
