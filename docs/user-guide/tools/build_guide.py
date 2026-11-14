"""Build the GVC beginner guide as PPTX and PDF from docs/user-guide/screens.

    PLAYWRIGHT_BROWSERS_PATH=... /tmp/gvi-docs-venv/bin/python docs/user-guide/tools/build_guide.py

Boxes are in 1440x900 page coordinates, the viewport the screens were captured at.
"""
from __future__ import annotations

import html
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont
from pptx import Presentation
from pptx.dml.color import RGBColor
from pptx.enum.shapes import MSO_SHAPE
from pptx.enum.text import PP_ALIGN, MSO_ANCHOR
from pptx.oxml.ns import qn
from pptx.util import Emu, Inches, Pt

ROOT = Path(__file__).resolve().parents[1]
SCREENS = ROOT / "screens"
BUILD = ROOT / "build"
ANNOTATED = BUILD / "annotated"
PPTX_OUT = ROOT / "GVC_User_Guide.pptx"
PDF_OUT = ROOT / "GVC_User_Guide.pdf"

PAGE_W, PAGE_H = 1440, 900
OUT_W = 1920
BADGE_FONT = "/usr/share/fonts/opentype/noto/NotoSansCJK-Bold.ttc"

TEAL = RGBColor(0x2A, 0x8C, 0x9E)
INK = RGBColor(0x14, 0x22, 0x2E)
MUTED = RGBColor(0x5B, 0x6B, 0x78)
RED = (229, 72, 77)
FONT = "Malgun Gothic"
CIRCLED = "①②③④⑤⑥⑦⑧⑨"
FOOTER = "GVC 사용 설명서 · v1.0.1 · Research Use Only — 임상 진단이나 환자 치료에 사용하지 않습니다"


def shot(section, title, image, boxes, steps, note=None):
    return {"kind": "shot", "section": section, "title": title, "image": image,
            "boxes": boxes, "steps": steps, "note": note}


def text(section, title, blocks):
    return {"kind": "text", "section": section, "title": title, "blocks": blocks}


SLIDES = [
    {"kind": "cover"},
    text("목차", "이 설명서에서 다루는 내용", [
        ("1. 시작하기", ["GVC 소개, 화면 구성, 조직 선택, 대시보드"]),
        ("2. Case로 분석하기 (VCF)", [
            "Project 만들기 → New case 입력 → VCF 업로드와 필터 → 동의 후 제출",
            "분석 진행 확인 → Case 상세 → Case Variant Workbench → 분류 결과 확인",
        ]),
        ("3. Single variant로 분석하기", [
            "Germline Workbench에서 유전자와 HGVSc 입력 → 결과 목록 → Batch로 여러 변이 실행",
        ]),
        ("4. 분류 결과 읽기", ["변이 정보, 근거(Evidence), ACMG 기준과 기관 판정 저장"]),
        ("5. 그 밖의 메뉴와 자주 묻는 질문", ["Panels, Clinical Reports, Organization, 재사용·재실행 규칙"]),
    ]),
    text("1. 시작하기", "GVC는 무엇을 하는 플랫폼인가요?", [
        ("GVC (Genolyx Variant Curation)", [
            "Germline 변이를 ACMG/AMP 기준으로 자동 분류하고, 근거를 한 화면에서 검토하는 플랫폼입니다.",
            "분류 엔진(SAM-VC)이 ClinVar, HGMD, gnomAD, SpliceAI, REVEL, ClinGen 등을 조회해 기준(PVS1, PM2 …)과 판정을 만듭니다.",
        ]),
        ("두 가지 시작 방법", [
            "Case: 환자 VCF를 올리면 품질·빈도·임상 필터를 거친 변이를 자동으로 분류합니다.",
            "Single variant: 유전자와 HGVSc(예: BRCA1 c.5266dupC)만 입력해 변이 하나를 바로 분류합니다.",
        ]),
        ("꼭 알아 둘 점", [
            "화면 상단의 Research Use Only 표시처럼, 결과는 연구용입니다. 최종 판정은 자격 있는 전문가가 근거를 검토해 확정합니다.",
            "모든 데이터는 선택한 조직(Organization) 안에서만 보입니다.",
        ]),
    ]),
    shot("1. 시작하기", "화면 구성과 대시보드", "01-dashboard", [
        (11, 87, 259, 150), (8, 190, 262, 660), (1170, 176, 1408, 216), (305, 267, 1406, 655),
    ], [
        "현재 조직과 내 역할입니다. 눌러서 다른 조직으로 바꿉니다.",
        "왼쪽 메뉴입니다. 처음에는 Cases와 Variant Workbench만 쓰면 됩니다.",
        "Project 만들기와 New case(새 분석 요청) 버튼입니다.",
        "Classifier workers: 분류 엔진 상태입니다. Idle은 다음 변이를 기다리는 중, Loading은 참조 데이터를 읽는 중(약 3분)입니다.",
    ], "메뉴는 역할 권한에 따라 다르게 보입니다. Literature·Classifications·Settings는 플랫폼 관리자에게만 보입니다."),
    shot("1. 시작하기", "조직(Organization) 선택", "22-org-switcher", [
        (11, 87, 259, 150), (11, 156, 267, 443),
    ], [
        "왼쪽 위 조직 이름을 누릅니다.",
        "작업할 조직을 고릅니다. 이후 보이는 Case, 변이, 보고서는 모두 이 조직의 것입니다.",
    ], "조직에 초대받지 않았다면 관리자에게 초대를 요청하세요. 초대 링크로 들어오면 그 조직이 목록에 나타납니다."),

    shot("2. Case로 분석하기", "준비: Project 만들기", "21-project-dialog", [
        (1170, 176, 1280, 216), (487, 410, 952, 447), (870, 548, 952, 586),
    ], [
        "대시보드에서 Project 버튼을 누릅니다.",
        "Project name을 입력하면 Project code가 자동으로 채워집니다.",
        "Create를 누릅니다.",
    ], "Case는 반드시 하나의 Project에 속합니다. Project가 하나도 없으면 New case 버튼이 비활성화됩니다."),
    shot("2. Case로 분석하기", "Cases 목록", "02-cases", [
        (322, 284, 1185, 320), (1286, 176, 1408, 216), (1040, 345, 1150, 895), (1180, 345, 1240, 895),
    ], [
        "Case 번호나 환자 별칭으로 검색합니다. 오른쪽에서 germline/somatic으로 거를 수 있습니다.",
        "New case로 새 분석을 요청합니다.",
        "Status: Draft → Queued → Running → Review Ready 순서로 바뀝니다. Failed는 분석 실패입니다.",
        "Run: Review Ready나 Failed인 Case를 다시 분석합니다. 기존 변이 목록은 새 결과로 바뀝니다.",
    ], "행을 누르면 Case 상세 화면이 열립니다."),
    shot("2. Case로 분석하기", "New case ① 검사와 Case 정보", "03-newcase-1", [
        (329, 488, 1384, 532), (329, 568, 1384, 610), (329, 648, 846, 690), (329, 762, 846, 805),
    ], [
        "Project (필수): Case를 넣을 Project를 고릅니다.",
        "Case number (필수, 2자 이상)와 Patient alias(선택, 비우면 환자 이름이나 Case 번호 사용).",
        "Test purpose: 유전 질환 분석은 Germline을 고릅니다. 입력은 VCF 하나입니다.",
        "Reference build (필수): GRCh38 또는 GRCh37. VCF를 올리면 헤더에서 자동으로 채워집니다.",
    ], "GRCh37 VCF는 분석 전에 GRCh38로 좌표를 변환합니다. Assay(예: WES)와 BED 첨부는 선택입니다."),
    shot("2. Case로 분석하기", "New case ② 임상 정보와 HPO", "23-hpo-suggest", [
        (329, 163, 1384, 246), (329, 287, 1384, 334), (329, 340, 1384, 592),
    ], [
        "Clinical indication: 의뢰 사유와 확인하려는 질문을 적습니다.",
        "HPO terms: 증상을 영어로 입력합니다(예: seizure).",
        "목록에서 가장 가까운 용어를 고릅니다. HPO 용어로 관련 유전자 목록이 만들어집니다.",
    ], "HPO terms와 Gene list 중 하나는 반드시 있어야 합니다. 둘 다 쓰면 함께 적용됩니다."),
    shot("2. Case로 분석하기", "New case ③ 유전자 목록과 주문 정보", "04-newcase-hpo", [
        (329, 219, 1384, 283), (329, 356, 846, 658), (329, 680, 846, 900), (866, 680, 1384, 900),
    ], [
        "Gene list: 공용 패널(예: Carrier 2000+)이나 조직 패널을 고릅니다. Secondary findings를 켜면 ACMG SF v3.2 유전자도 남깁니다.",
        "Report pairing과 병원 정보: 보고서 모드, 병원, 의사, 의무기록·검체 번호(선택).",
        "Patient (필수): 환자 이름, 생년월일, 성별, Affected 여부.",
        "Sample and report details: 검체 채취일(필수), 보고서 언어와 형식.",
    ])
    ,
    shot("2. Case로 분석하기", "New case ④ VCF 업로드와 필터", "24-filter-type", [
        (329, 146, 1384, 220), (329, 272, 650, 313), (329, 343, 1384, 405), (329, 643, 1384, 742), (329, 775, 530, 812),
    ], [
        "VCF 또는 VCF.GZ 파일을 선택합니다(필수).",
        "Filter test type (필수): Carrier screening, Rare disease, Hereditary cancer, Health screen, No test type 중 검사 목적에 맞게 고릅니다.",
        "품질 기준: 최대 allele frequency(기본 0.001 = 0.1%), QUAL, GQ, DP. 비우면 그 기준을 쓰지 않습니다.",
        "고른 test type의 규칙(ClinVar 판정, 인트론·UTR 처리)이 여기에 설명됩니다.",
        "Preview what will be kept로 제출 전에 남을 변이 수를 미리 봅니다.",
    ], "빈도는 VCF의 gnomAD 값을 쓰고, 값이 없으면 서버의 gnomAD v4.1 색인에서 찾습니다. FILTER is PASS가 켜져 있으면 PASS가 아닌 자리는 제외됩니다."),
    shot("2. Case로 분석하기", "New case ⑤ 동의와 제출", "06-newcase-submit", [
        (329, 545, 1384, 620), (329, 636, 1384, 710), (329, 724, 1384, 768), (1160, 802, 1384, 843),
    ], [
        "Clinical analysis consent (필수): 분석과 전문가 해석에 대한 동의입니다.",
        "Research & quality use (선택): 비식별 데이터의 연구·품질 개선 사용 동의입니다.",
        "빨간 문구는 아직 비어 있는 필수 항목입니다. 모두 채우면 사라집니다.",
        "Submit analysis request를 누르면 VCF가 조직 전용 저장소로 올라가고 분석이 시작됩니다.",
    ], "제출 전까지는 아무것도 저장되지 않습니다. 업로드한 원본 파일과 동의 범위는 감사 기록으로 남습니다."),
    shot("2. Case로 분석하기", "분석 진행 확인: Analysis timeline", "25-case-timeline", [
        (360, 175, 820, 282), (360, 435, 820, 900), (867, 268, 1384, 528),
    ], [
        "가장 위가 최신 단계입니다. Review Ready가 되면 변이 검토를 시작할 수 있습니다.",
        "필터가 적용된 순서와 단계별 제외·남은 변이 수입니다. 변이는 처음 걸린 단계에서 제외됩니다.",
        "Input files: 원본 VCF와 주석이 추가된 VCF(SHA-256 포함). 주석 VCF는 내려받을 수 있습니다.",
    ], "필터를 통과한 변이는 자동으로 분류 대기열에 들어갑니다. 대기열은 Case당 최대 200개이고, 엑손에서 20 bp보다 먼 인트론 변이는 자동 분류하지 않습니다."),
    shot("2. Case로 분석하기", "Case 상세 화면", "07-case-detail", [
        (305, 267, 567, 412), (1278, 176, 1408, 216), (1309, 441, 1406, 476), (866, 492, 1408, 856),
    ], [
        "Analysis status와 남은 변이·검체·파일 수입니다.",
        "변이 수 버튼(예: 54 variants)을 누르면 Case Variant Workbench가 열립니다.",
        "Edit order로 주문 정보와 필터를 고칠 수 있습니다.",
        "Filters used for this analysis: 이번 분석에 실제로 쓰인 필터 값입니다.",
    ], "아래로 내리면 패널 유전자 목록, 환자·검체 정보, Analysis timeline, Input files가 이어집니다."),
    shot("2. Case로 분석하기", "Case Variant Workbench", "09-case-workbench", [
        (300, 382, 705, 416), (305, 430, 1408, 497), (309, 515, 1406, 558), (304, 575, 1406, 612),
    ], [
        "분류 상태(예: 54 classified)입니다. Log로 진행 기록을 보고, Run variant classifier로 아직 분류되지 않은 변이를 대기열에 넣습니다.",
        "요약: P/LP 변이 수와 해당 유전자입니다.",
        "탭: Variants, Priority, ClinVar filtered, Secondary findings, PGx, Review Case, Gene database.",
        "분류(ACMG), 유전자, ClinVar, VAF로 목록을 거릅니다.",
    ], "이미 분류된 변이는 다시 대기열에 들어가지 않습니다. 맨 위 노란 상자처럼, AI 초안은 전문가 판정과 보고서 서명을 대신하지 않습니다."),
    shot("2. Case로 분석하기", "Case 분류 결과 열기", "10-case-batch", [
        (1155, 176, 1280, 216), (1048, 176, 1150, 216), (305, 260, 1408, 900),
    ], [
        "Review batch를 누르면 이 Case의 첫 번째 분류 결과가 열립니다.",
        "Run batch: 대기(Queued) 중이거나 실패한 항목을 다시 실행합니다.",
        "Add variant: VCF에 없던 변이를 이 Case에 직접 추가할 때 씁니다.",
    ], "Case마다 'Case 번호 (#id)' 이름의 Batch가 자동으로 만들어집니다. Variant Workbench → Open Germline → All entries에서 그 이름을 누르면 이 화면이 열립니다."),
    shot("2. Case로 분석하기", "Case 변이의 분류 결과", "30-case-review", [
        (325, 140, 640, 240), (790, 140, 1390, 180), (325, 325, 1185, 352), (343, 640, 1380, 730),
    ], [
        "어느 Case의 몇 번째 변이인지, 전사체와 엔진 버전입니다. 왼쪽 위 링크로 Case Batch로 돌아갑니다.",
        "최종 분류(예: Likely Pathogenic)와 변이 선택 상자, Prev/Next로 변이를 넘겨 봅니다.",
        "변이 정보: 유전자, HGVSc, 게놈 좌표, rsID, 전사체, 단백질 변화.",
        "주요 주석: consequence, CADD, REVEL, gnomAD AF, 엑손 위치, NMD·truncation 예측.",
    ], "결과 화면 읽는 법은 4장에서 자세히 설명합니다."),

    shot("3. Single variant로 분석하기", "Variant Workbench 들어가기", "11-workbench-landing", [
        (329, 510, 487, 548), (867, 292, 1406, 595),
    ], [
        "왼쪽 메뉴 Variant Workbench → Open Germline을 누릅니다.",
        "Somatic Workbench는 암 패널 Case를 위한 별도 흐름입니다. 이 설명서에서는 다루지 않습니다.",
    ]),
    shot("3. Single variant로 분석하기", "Germline Workbench 화면", "12-germline-workbench", [
        (305, 260, 845, 644), (867, 260, 1406, 644), (305, 665, 1406, 900),
    ], [
        "Run a single variant: 변이 하나를 바로 분류합니다.",
        "New batch: 이름을 정한 묶음에 여러 변이를 넣고 한 번에 실행합니다.",
        "All entries: Single variant, Batch, Case Batch가 모두 모인 목록입니다.",
    ]),
    shot("3. Single variant로 분석하기", "Single variant 입력과 실행", "13-single-form", [
        (325, 413, 567, 474), (584, 413, 825, 450), (325, 510, 567, 548), (325, 563, 453, 600),
    ], [
        "Gene: HGNC 유전자 기호를 입력합니다. '…confirmed'가 보여야 실행할 수 있습니다.",
        "HGVSc: c. 표기로 입력합니다(예: c.722A>T, c.5266dupC, c.444+1G>A).",
        "Transcript (선택): RefSeq NM 번호(예: NM_001079668.3). 비우면 엔진이 대표 전사체를 고릅니다.",
        "Run variant를 누르면 분류가 시작됩니다. 보통 몇 분 걸립니다.",
    ], "같은 유전자와 HGVSc의 분류 결과가 이미 있으면 엔진을 다시 돌리지 않고 그 결과를 바로 연결합니다. Single variant 실행은 PubMed 문헌 검색도 함께 합니다."),
    shot("3. Single variant로 분석하기", "진행 상황과 결과 목록", "29-germline-entries", [
        (325, 67, 773, 104), (322, 311, 1000, 350), (850, 190, 1092, 895), (1318, 190, 1392, 895),
    ], [
        "유전자, HGVSc, 전사체, ACMG 분류, 상태, 이름으로 검색합니다.",
        "Single variant 행입니다. 유전자·HGVSc·전사체와 ClinVar 판정이 함께 보입니다.",
        "엔진의 ACMG 분류, 기관 판정(Institutional), 상태(Queued → Loading → Running → Done)입니다.",
        "Review를 누르면 분류 결과가 열립니다.",
    ], "Log는 진행 기록, Re-run은 다시 분석, Delete는 삭제입니다. Batch 행은 이름을 누르면 Batch 화면이 열립니다. 표 오른쪽 위 Fit/Full로 표 너비를 바꿉니다."),
    shot("3. Single variant로 분석하기", "여러 변이를 Batch로 실행하기", "20-batch-5", [
        (304, 140, 510, 215), (305, 300, 1408, 830), (325, 845, 465, 882), (1048, 176, 1150, 216), (1155, 176, 1280, 216),
    ], [
        "Germline Workbench의 New batch에서 이름을 정해 Batch를 만듭니다. 연필 아이콘으로 이름을 바꿀 수 있습니다.",
        "Add variant: Gene과 HGVSc는 필수, 전사체·p.·Lab ID·Case ID·PMIDs·Clinical notes는 선택입니다.",
        "Add to batch로 추가합니다. 추가한 변이는 Queued로 기다립니다.",
        "모두 넣은 뒤 Run batch를 누릅니다. 한 번에 하나씩 Loading → Running으로 진행합니다.",
        "끝나면 Review batch로 결과를 차례로 검토합니다.",
    ], "이미 분석된 유전자 + HGVSc는 추가하는 즉시 저장된 결과가 연결되어 Done이 됩니다. Single variant로 실행한 변이는 'Single variants'라는 공용 Batch에 쌓입니다."),

    shot("4. 분류 결과 읽기", "결과 화면 윗부분", "15-review", [
        (750, 140, 1390, 180), (325, 218, 630, 240), (325, 325, 1105, 352), (325, 452, 1387, 532), (343, 620, 1380, 660),
    ], [
        "엔진의 최종 분류와 변이 선택, Prev/Next 이동입니다.",
        "Batch 안의 순서, 전사체, 분류 엔진 버전입니다.",
        "변이 식별 정보: 유전자, HGVSc, g. 좌표, rsID, 전사체.",
        "Gene profile: 유전자 질환 기전과 ClinGen 정보입니다.",
        "Variant annotation: consequence, p. 표기, CADD, REVEL, gnomAD AF, 엑손 위치. 아래 그림은 변이가 놓인 엑손입니다.",
    ]),
    shot("4. 분류 결과 읽기", "근거(Evidence) 살펴보기", "28-review-evidence", [
        (325, 72, 1387, 252), (325, 266, 1387, 420), (343, 481, 831, 613), (343, 685, 1050, 820),
    ], [
        "In silico splicing: SpliceAI와 Pangolin 점수와 영향 위치(bp)입니다. 점수가 높을수록 splicing 변화 가능성이 큽니다.",
        "ClinVar, HGMD, ClinGen, GeneReviews, UniProt, MetaDome 결과와 바로가기 링크입니다.",
        "Also reported as: 같은 변이의 다른 전사체 표기입니다. 논문 검색에 함께 씁니다(다른 변이가 아닙니다).",
        "같은 자리·같은 아미노산의 다른 병원성 변이입니다. PS1, PM5, PM1 같은 기준의 근거가 됩니다.",
    ]),
    shot("4. 분류 결과 읽기", "ACMG 기준과 기관 판정 저장", "27-review-bottom", [
        (325, 517, 845, 632), (866, 523, 1050, 612), (325, 655, 1387, 845),
    ], [
        "Institutional classification: 검토자가 기관 판정을 고르고 Save를 누릅니다. 엔진 분류와 따로 저장됩니다.",
        "ACMG logic: 엔진이 적용한 기준 코드와 최종 분류입니다.",
        "Classification summary: 각 기준의 강도(Very strong, Strong, Moderate, Supporting)와 적용 이유입니다.",
    ], "Evidence 표의 Allelic context, ClinGen, UniProt, MetaDome 줄을 함께 확인한 뒤 기관 판정을 정하세요."),
    text("4. 분류 결과 읽기", "결과는 어떻게 저장되고 재사용되나요?", [
        ("저장", [
            "분류가 끝나면 요약(분류, 기준 코드, 주요 점수)은 데이터베이스에, 전체 결과 문서는 조직 전용 저장소에 남습니다.",
            "기관 판정(Institutional)은 각 실행 행에 따로 저장됩니다.",
        ]),
        ("재사용", [
            "Single variant, Batch, Case 모두 같은 유전자 + HGVSc의 완료된 결과가 있으면 엔진을 다시 돌리지 않고 그 결과를 붙입니다.",
            "다른 조직의 결과를 재사용할 때는 엔진 분석만 가져오고, 기관 판정은 비워 둡니다.",
        ]),
        ("다시 분석하기 (Re-run)", [
            "분류 규칙이나 참조 데이터가 바뀐 뒤 새 결과가 필요하면 결과 목록의 Re-run을 누릅니다. 그때만 엔진이 다시 실행됩니다.",
            "Case 전체를 다시 분석하려면 Cases 목록의 Run을 누릅니다. 기존 변이 목록과 분류가 새 결과로 바뀝니다.",
        ]),
    ]),

    shot("5. 그 밖의 메뉴", "Panels: 유전자 목록 관리", "17-panels", [
        (329, 388, 1384, 545), (329, 568, 1384, 900),
    ], [
        "Gene lists: 공용 패널(Shared)과 조직 패널입니다. Edit, Copy, Delete로 관리합니다.",
        "New gene list: 이름, 설명, Reference build를 정하고 유전자 목록이나 BED 파일을 넣어 새 패널을 만듭니다.",
    ], "여기서 만든 패널은 New case의 Gene list에서 고를 수 있습니다."),
    shot("5. 그 밖의 메뉴", "Clinical Reports", "18-reports", [
        (1278, 176, 1408, 216), (305, 267, 1408, 583),
    ], [
        "Templates: 보고서 양식을 관리합니다.",
        "Somatic 보고서 초안, 전자 서명된 보고서, 수정본이 여기에 모입니다. 초안은 Case 상세 화면에서 승인된 변이로 만듭니다.",
    ]),
    shot("5. 그 밖의 메뉴", "Organization: 조직과 구성원 관리", "19-organization", [
        (305, 267, 1408, 575), (305, 605, 1408, 900),
    ], [
        "Organization identity: 조직 이름과 식별자를 바꾸거나 조직을 삭제합니다(Super administrator 전용).",
        "Provision organization: 새 조직을 만듭니다(플랫폼 관리자 전용). 아래로 내리면 Active members(구성원과 역할)와 Invite member(7일 동안 유효한 초대 링크)가 있습니다.",
    ], "일반 사용자에게는 권한이 있는 항목만 보입니다. 조직 삭제는 그 조직의 모든 Case와 파일을 지우므로 주의하세요."),
    text("5. 자주 묻는 질문", "자주 묻는 질문", [
        ("New case 버튼이 눌리지 않아요.", ["조직에 Project가 없습니다. 대시보드의 Project 버튼으로 먼저 만드세요."]),
        ("Submit이 비활성화되어 있어요.", ["제출 버튼 위 빨간 문구에 비어 있는 필수 항목이 나옵니다. VCF, 환자 정보, 검체 채취일, 동의, HPO 또는 Gene list, Filter test type을 확인하세요."]),
        ("분류가 Loading에서 오래 멈춰 있어요.", ["분류 엔진이 막 시작되면 참조 데이터(ClinVar, HGMD)를 읽는 데 약 3~4분 걸립니다. 그 뒤에는 바로 처리됩니다."]),
        ("Case의 일부 변이가 자동 분류되지 않았어요.", ["한 번에 대기열에 들어가는 변이는 Case당 최대 200개이고, 엑손에서 20 bp보다 먼 인트론 변이는 자동 분류에서 빠집니다. Case Variant Workbench에서 Run variant classifier를 다시 누르면 아직 분류되지 않은 변이가 이어서 들어갑니다. 깊은 인트론 변이는 Single variant로 따로 실행하세요."]),
        ("규칙이 바뀌었는데 예전 결과가 그대로예요.", ["저장된 결과는 자동으로 바뀌지 않습니다. 결과 목록에서 Re-run을 눌러 다시 분석하세요."]),
    ]),
]


def font(size: int) -> ImageFont.FreeTypeFont:
    return ImageFont.truetype(BADGE_FONT, size)


def annotate(name: str, boxes: list[tuple[int, int, int, int]]) -> Path:
    src = Image.open(SCREENS / f"{name}.png").convert("RGB")
    scale = OUT_W / PAGE_W
    image = src.resize((OUT_W, round(src.height * OUT_W / src.width)), Image.LANCZOS)
    draw = ImageDraw.Draw(image)
    badge = font(26)
    for index, (x1, y1, x2, y2) in enumerate(boxes, start=1):
        box = [round(x1 * scale), round(y1 * scale), round(x2 * scale), round(y2 * scale)]
        draw.rounded_rectangle(box, radius=10, outline=RED, width=5)
        r = 21
        cx = max(box[0] + 4, r + 2)
        cy = max(box[1] + 4, r + 2)
        draw.ellipse([cx - r, cy - r, cx + r, cy + r], fill=RED, outline=(255, 255, 255), width=3)
        draw.text((cx, cy - 1), str(index), fill=(255, 255, 255), font=badge, anchor="mm")
    out = ANNOTATED / f"{name}.jpg"
    image.save(out, quality=88, optimize=True)
    return out


def set_run(run, size: float, bold=False, color=INK) -> None:
    run.font.size = Pt(size)
    run.font.bold = bold
    run.font.color.rgb = color
    run.font.name = FONT
    rpr = run._r.get_or_add_rPr()
    for tag in ("a:ea", "a:cs"):
        el = rpr.find(qn(tag))
        if el is None:
            el = rpr.makeelement(qn(tag), {})
            rpr.append(el)
        el.set("typeface", FONT)


def add_text(slide, left, top, width, height, paragraphs, anchor=MSO_ANCHOR.TOP):
    box = slide.shapes.add_textbox(left, top, width, height)
    frame = box.text_frame
    frame.word_wrap = True
    frame.vertical_anchor = anchor
    frame.margin_left = frame.margin_right = Inches(0.05)
    first = True
    for text_value, size, bold, color, space in paragraphs:
        paragraph = frame.paragraphs[0] if first else frame.add_paragraph()
        first = False
        paragraph.space_after = Pt(space)
        set_run(paragraph.add_run(), size, bold, color)
        paragraph.runs[0].text = text_value
    return box


def header(slide, section: str, title: str) -> None:
    add_text(slide, Inches(0.5), Inches(0.25), Inches(12.3), Inches(0.35), [(section.upper(), 11, True, TEAL, 0)])
    add_text(slide, Inches(0.5), Inches(0.52), Inches(12.3), Inches(0.6), [(title, 24, True, INK, 0)])
    line = slide.shapes.add_shape(MSO_SHAPE.RECTANGLE, Inches(0.5), Inches(1.17), Inches(12.33), Emu(9525))
    line.fill.solid()
    line.fill.fore_color.rgb = RGBColor(0xD5, 0xDE, 0xE4)
    line.line.fill.background()


def footer(slide, number: int) -> None:
    add_text(slide, Inches(0.5), Inches(7.08), Inches(10), Inches(0.3), [(FOOTER, 9, False, MUTED, 0)])
    box = add_text(slide, Inches(12.0), Inches(7.08), Inches(0.83), Inches(0.3), [(str(number), 9, False, MUTED, 0)])
    box.text_frame.paragraphs[0].alignment = PP_ALIGN.RIGHT


def build_pptx(slides: list[dict]) -> None:
    deck = Presentation()
    deck.slide_width = Inches(13.333)
    deck.slide_height = Inches(7.5)
    blank = deck.slide_layouts[6]
    for number, spec in enumerate(slides, start=1):
        slide = deck.slides.add_slide(blank)
        if spec["kind"] == "cover":
            band = slide.shapes.add_shape(MSO_SHAPE.RECTANGLE, 0, 0, deck.slide_width, Inches(0.18))
            band.fill.solid()
            band.fill.fore_color.rgb = TEAL
            band.line.fill.background()
            add_text(slide, Inches(0.9), Inches(2.0), Inches(11.5), Inches(3.4), [
                ("GENOLYX VARIANT CURATION", 14, True, TEAL, 10),
                ("GVC 사용 설명서", 44, True, INK, 8),
                ("처음 사용하는 분을 위한 안내 — Case(VCF)와 Single variant 분류", 20, False, INK, 22),
                ("버전 v1.0.1 · 2026년 11월", 13, False, MUTED, 4),
                ("Research Use Only — 결과는 연구용이며 임상 진단이나 환자 치료에 사용하지 않습니다.", 13, False, MUTED, 0),
            ])
            continue
        header(slide, spec["section"], spec["title"])
        if spec["kind"] == "shot":
            image = ANNOTATED / f"{spec['image']}.jpg"
            pic = slide.shapes.add_picture(str(image), Inches(0.5), Inches(1.4), width=Inches(8.45))
            pic.line.color.rgb = RGBColor(0xD5, 0xDE, 0xE4)
            pic.line.width = Pt(0.75)
            paragraphs = []
            for index, step in enumerate(spec["steps"]):
                paragraphs.append((f"{CIRCLED[index]}  {step}", 12.5, False, INK, 9))
            add_text(slide, Inches(9.2), Inches(1.4), Inches(3.65), Inches(4.6), paragraphs)
            if spec.get("note"):
                note = slide.shapes.add_shape(MSO_SHAPE.ROUNDED_RECTANGLE, Inches(9.2), Inches(5.55), Inches(3.65), Inches(1.4))
                note.adjustments[0] = 0.08
                note.fill.solid()
                note.fill.fore_color.rgb = RGBColor(0xEA, 0xF4, 0xF6)
                note.line.fill.background()
                frame = note.text_frame
                frame.word_wrap = True
                frame.vertical_anchor = MSO_ANCHOR.MIDDLE
                frame.margin_left = frame.margin_right = Inches(0.12)
                paragraph = frame.paragraphs[0]
                set_run(paragraph.add_run(), 10.5, False, INK)
                paragraph.runs[0].text = "TIP  " + spec["note"]
        else:
            paragraphs = []
            for heading, lines in spec["blocks"]:
                paragraphs.append((heading, 15, True, TEAL, 4))
                for line in lines:
                    paragraphs.append(("•  " + line, 13, False, INK, 4))
                paragraphs[-1] = paragraphs[-1][:4] + (14,)
            add_text(slide, Inches(0.6), Inches(1.45), Inches(12.1), Inches(5.5), paragraphs)
        footer(slide, number)
    deck.save(PPTX_OUT)


CSS = """
@page { size: 13.333in 7.5in; margin: 0; }
* { box-sizing: border-box; }
body { margin: 0; font-family: 'Noto Sans CJK KR', sans-serif; color: #14222e; word-break: keep-all; overflow-wrap: anywhere; }
.slide { width: 13.333in; height: 7.5in; position: relative; overflow: hidden; page-break-after: always; background: #fff; }
.section { position: absolute; left: .5in; top: .3in; font-size: 11pt; font-weight: 700; color: #2a8c9e; letter-spacing: .04em; }
.title { position: absolute; left: .5in; top: .55in; font-size: 24pt; font-weight: 700; }
.rule { position: absolute; left: .5in; right: .5in; top: 1.17in; border-top: 1px solid #d5dee4; }
.shot { position: absolute; left: .5in; top: 1.4in; width: 8.45in; border: 1px solid #d5dee4; }
.steps { position: absolute; left: 9.2in; top: 1.4in; width: 3.65in; font-size: 12pt; line-height: 1.45; }
.steps p { margin: 0 0 9pt 0; }
.tip { position: absolute; left: 9.2in; top: 5.55in; width: 3.65in; height: 1.4in; background: #eaf4f6; border-radius: 10px;
       padding: 0 .12in; font-size: 10pt; line-height: 1.4; display: flex; align-items: center; }
.body { position: absolute; left: .6in; top: 1.45in; width: 12.1in; font-size: 13pt; line-height: 1.5; }
.body h3 { margin: 0 0 4pt 0; font-size: 15pt; color: #2a8c9e; }
.body ul { margin: 0 0 14pt 0; padding-left: 1.1em; }
.footer { position: absolute; left: .5in; right: .5in; bottom: .18in; font-size: 9pt; color: #5b6b78; display: flex; justify-content: space-between; }
.cover .band { position: absolute; left: 0; right: 0; top: 0; height: .18in; background: #2a8c9e; }
.cover .inner { position: absolute; left: .9in; top: 2.1in; width: 11.5in; }
.cover .kicker { font-size: 14pt; font-weight: 700; color: #2a8c9e; letter-spacing: .06em; }
.cover h1 { font-size: 44pt; margin: 10pt 0 8pt; }
.cover .sub { font-size: 20pt; margin-bottom: 22pt; }
.cover .meta { font-size: 13pt; color: #5b6b78; margin: 0 0 4pt; }
"""


def build_html(slides: list[dict]) -> str:
    parts = [f"<!doctype html><html lang='ko'><head><meta charset='utf-8'><style>{CSS}</style></head><body>"]
    for number, spec in enumerate(slides, start=1):
        if spec["kind"] == "cover":
            parts.append(
                "<section class='slide cover'><div class='band'></div><div class='inner'>"
                "<div class='kicker'>GENOLYX VARIANT CURATION</div><h1>GVC 사용 설명서</h1>"
                "<div class='sub'>처음 사용하는 분을 위한 안내 — Case(VCF)와 Single variant 분류</div>"
                "<p class='meta'>버전 v1.0.1 · 2026년 11월</p>"
                "<p class='meta'>Research Use Only — 결과는 연구용이며 임상 진단이나 환자 치료에 사용하지 않습니다.</p>"
                "</div></section>"
            )
            continue
        parts.append("<section class='slide'>")
        parts.append(f"<div class='section'>{html.escape(spec['section'].upper())}</div>")
        parts.append(f"<div class='title'>{html.escape(spec['title'])}</div><div class='rule'></div>")
        if spec["kind"] == "shot":
            image = (ANNOTATED / f"{spec['image']}.jpg").as_uri()
            parts.append(f"<img class='shot' src='{image}'>")
            steps = "".join(
                f"<p>{CIRCLED[i]}&nbsp; {html.escape(step)}</p>" for i, step in enumerate(spec["steps"])
            )
            parts.append(f"<div class='steps'>{steps}</div>")
            if spec.get("note"):
                parts.append(f"<div class='tip'><div><b>TIP</b>&nbsp; {html.escape(spec['note'])}</div></div>")
        else:
            body = "".join(
                f"<h3>{html.escape(h)}</h3><ul>{''.join(f'<li>{html.escape(l)}</li>' for l in lines)}</ul>"
                for h, lines in spec["blocks"]
            )
            parts.append(f"<div class='body'>{body}</div>")
        parts.append(f"<div class='footer'><span>{html.escape(FOOTER)}</span><span>{number}</span></div></section>")
    parts.append("</body></html>")
    return "".join(parts)


def build_pdf(slides: list[dict]) -> None:
    from playwright.sync_api import sync_playwright

    page_html = BUILD / "guide.html"
    page_html.write_text(build_html(slides), encoding="utf-8")
    with sync_playwright() as pw:
        browser = pw.chromium.launch()
        page = browser.new_page()
        page.goto(page_html.as_uri())
        page.wait_for_load_state("networkidle")
        page.pdf(path=str(PDF_OUT), width="13.333in", height="7.5in", print_background=True)
        browser.close()


def main() -> None:
    ANNOTATED.mkdir(parents=True, exist_ok=True)
    for spec in SLIDES:
        if spec["kind"] == "shot":
            annotate(spec["image"], spec["boxes"])
    build_pptx(SLIDES)
    build_pdf(SLIDES)
    print("slides", len(SLIDES))
    print("wrote", PPTX_OUT)
    print("wrote", PDF_OUT)


if __name__ == "__main__":
    main()
