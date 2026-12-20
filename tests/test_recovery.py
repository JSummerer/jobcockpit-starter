"""New recovery-candidate regression; synthetic data and owned server only."""
from pathlib import Path
import subprocess
import sys
import unittest

class RecoveryHandoffTests(unittest.TestCase):
    def test_dynamic_port_handoff_executes_on_inactive_copy(self):
        result = subprocess.run([sys.executable, '-B', str(Path(__file__).with_name('recovery_restore_port.py'))], capture_output=True, text=True, timeout=30)
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertIn('PASS generated native restore command', result.stdout)
