"""Exercise CLI reachability classification without a running service."""
from importlib.machinery import SourceFileLoader
from importlib.util import module_from_spec, spec_from_loader
from io import BytesIO
from pathlib import Path
import unittest
from unittest.mock import patch
from urllib.error import HTTPError


loader = SourceFileLoader('superagent_cli', str(Path(__file__).resolve().parents[1] / 'scripts/dsh-superagent'))
cli = module_from_spec(spec_from_loader(loader.name, loader))
loader.exec_module(cli)


class ServiceAuthTest(unittest.TestCase):
    def test_protected_endpoint_reports_reachability_without_health(self):
        url = 'http://127.0.0.1:3082'
        with patch.object(cli.urllib.request, 'urlopen',
                          side_effect=HTTPError(url, 401, '', {}, BytesIO(b'{"error":"Authentication required"}'))):
            current = cli.state(url)
        self.assertTrue(current['authentication_required'])
        self.assertIsNone(current['health'])
        self.assertEqual(cli.outcome([1], current), 0)
        self.assertEqual(cli.outcome([], current), 1)
        self.assertEqual(cli.outcome([1, 2], current), 1)

    def test_unrelated_401_does_not_count_as_the_management_endpoint(self):
        url = 'http://127.0.0.1:3082'
        with patch.object(cli.urllib.request, 'urlopen',
                          side_effect=HTTPError(url, 401, '', {}, BytesIO(b'Unauthorized'))):
            self.assertIsNone(cli.state(url))


if __name__ == '__main__':
    unittest.main()
