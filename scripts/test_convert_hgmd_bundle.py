import gzip,io,json,tarfile,tempfile,unittest
from pathlib import Path
from openpyxl import load_workbook
from convert_hgmd_bundle import parse_values,convert,REQUIRED

class ConverterTests(unittest.TestCase):
 def test_quotes_backslashes_unicode_and_null(self):
  text=r"('a\'b','c\\d','line\nnext','x''y','한글',NULL,0,1.2e-5);"
  self.assertEqual(list(parse_values(text)),[["a'b",'c\\d','line\nnext',"x'y",'한글',None,'0','1.2e-5']])
 def test_rows_and_semicolons_inside_strings(self):
  self.assertEqual(list(parse_values("('a;b',1),('c',2);\n")),[['a;b','1'],['c','2']])
 def test_unknown_sql_is_rejected(self):
  for value in ["(NOW());", "('broken);", "(1); DROP TABLE allmut;", "(1)"]:
   with self.assertRaises(ValueError):list(parse_values(value))
 def test_wildcard_escapes_remain_literal(self):
  self.assertEqual(list(parse_values(r"('\%','\_');")),[['\\%','\\_']])
 def test_template_roundtrip_preserves_formulalike_text_and_identifiers(self):
  with tempfile.TemporaryDirectory() as d:
   d=Path(d);columns=sorted(REQUIRED);row={c:'value' for c in columns};row.update(acc_num='CMTEST1',gene='SYNTHETIC',hgvs='c.1A>G',tag='DM?',disease='=not_a_formula',pmid='00123456',pmidAll='123456;789012',refseq='NM_000001.2')
   sql='CREATE TABLE `allmut` (\n'+''.join('  `'+c+'` text,\n' for c in columns)+') ENGINE=MyISAM;\nINSERT INTO `allmut` VALUES ('+','.join("'"+row[c]+"'" for c in columns)+');\nUNLOCK TABLES;\n'
   data=gzip.compress(sql.encode());bundle=d/'bundle.tar.gz'
   with tarfile.open(bundle,'w:gz') as t:
    info=tarfile.TarInfo('hgmd_pro-2026.2.dump.gz');info.size=len(data);t.addfile(info,io.BytesIO(data))
   output=d/'HGMD_2026_V2_hg38.xltx';report=convert(bundle,output,'2026.2')
   self.assertTrue(report['allValuesVerified']);self.assertEqual(report['rows'],1)
   w=load_workbook(output,read_only=True,data_only=False);values=list(w['allmut'].values);self.assertTrue(w.template);w.close()
   self.assertEqual(values[1][columns.index('disease')],'=not_a_formula');self.assertEqual(values[1][columns.index('pmid')],'00123456')
   with self.assertRaises(ValueError):convert(bundle,output,'2026.2')
if __name__=='__main__':unittest.main()
