import unittest
from unittest.mock import patch

from scripts import setup_env


class PlatformLockTests(unittest.TestCase):
    def test_linux_does_not_select_the_macos_lock(self):
        with patch.object(setup_env.os, 'name', 'posix'), \
                patch.object(setup_env.platform, 'system', return_value='Linux'), \
                patch.object(setup_env.platform, 'machine', return_value='x86_64'):
            self.assertEqual(setup_env.platform_tag(), 'linux')

    def test_darwin_selects_the_macos_lock(self):
        with patch.object(setup_env.os, 'name', 'posix'), \
                patch.object(setup_env.platform, 'system', return_value='Darwin'):
            self.assertEqual(setup_env.platform_tag(), 'macos')

    def test_windows_selects_its_own_lock(self):
        with patch.object(setup_env.os, 'name', 'nt'):
            self.assertEqual(setup_env.platform_tag(), 'windows')
