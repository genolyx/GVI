import os,tempfile,unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch,MagicMock
from engine.service.hgmd_reference import RELEASES,resolve_hgmd_path,hgmd_identity
from engine.service.config import WorkerSettings,HGMD_DISABLED_SENTINEL

class HgmdReferenceTests(unittest.TestCase):
 def setUp(self):
  self.tmp=tempfile.TemporaryDirectory();self.addCleanup(self.tmp.cleanup);self.root=Path(self.tmp.name);self.catalog=self.root/'catalog';self.catalog.mkdir()
  for filename in RELEASES.values():(self.catalog/filename).write_text('fixture')
  self.env={'VC_DATA_ROOT':str(self.root),'VC_HGMD_DIR':str(self.catalog),'VC_HGMD_PATH':str(self.catalog/RELEASES['2025.4']),'VC_DISABLE_GEMINI':'1'}
 def select(self,version):(self.root/'hgmd-source').write_text(version+'\n')
 def test_default_selected_and_rollback(self):
  self.assertEqual(resolve_hgmd_path(str(self.root),self.env),self.env['VC_HGMD_PATH'])
  for version in ['2026.2','2025.4']:
   self.select(version);self.assertEqual(resolve_hgmd_path(str(self.root),self.env),str(self.catalog/RELEASES[version]))
 def test_unknown_and_missing_selections_do_not_fall_back(self):
  self.select('../../other')
  with self.assertRaises(ValueError):resolve_hgmd_path(str(self.root),self.env)
  self.select('2026.2');(self.catalog/RELEASES['2026.2']).unlink()
  with self.assertRaises(FileNotFoundError):resolve_hgmd_path(str(self.root),self.env)
 def test_worker_environment_uses_selected_file_and_honors_disabled(self):
  self.select('2026.2')
  with patch.dict(os.environ,self.env,clear=True):
   settings=WorkerSettings.from_env();settings.apply_engine_env();self.assertEqual(os.environ['VC_HGMD_PATH'],str(self.catalog/RELEASES['2026.2']))
  with patch.dict(os.environ,{**self.env,'ENGINE_HGMD_ENABLED':'false'},clear=True):
   settings=WorkerSettings.from_env();settings.apply_engine_env();self.assertEqual(os.environ['VC_HGMD_PATH'],HGMD_DISABLED_SENTINEL)
 def test_workbook_change_changes_identity(self):
  file=str(self.catalog/RELEASES['2025.4']);before=hgmd_identity(file);Path(file).write_text('changed contents');self.assertNotEqual(before,hgmd_identity(file))
 def test_worker_finishes_current_variant_then_restarts_before_claiming_another(self):
  from engine.service import worker
  self.select('2025.4');fake=MagicMock();fake.claim.return_value=SimpleNamespace(run_id=1,gene='TEST',hgvs_c='c.1A>G')
  def finish(*_):self.select('2026.2')
  with patch.dict(os.environ,self.env,clear=True),patch.object(worker,'EngineApiClient',return_value=fake),patch.object(worker,'_start_probe_server'),patch.object(worker,'_install_signal_handlers'),patch.object(worker,'load_engine'),patch.object(worker,'_Heartbeat'),patch.object(worker,'_process',side_effect=finish) as process,patch.object(worker.os,'execv',side_effect=RuntimeError('reexec')) as execute:
   worker._shutdown.clear()
   with self.assertRaisesRegex(RuntimeError,'reexec'):worker.main()
   process.assert_called_once();fake.claim.assert_called_once();execute.assert_called_once();self.assertEqual(execute.call_args.args[1][1:],['-m','engine.service.worker'])
   worker._shutdown.clear()

if __name__=='__main__':unittest.main()
