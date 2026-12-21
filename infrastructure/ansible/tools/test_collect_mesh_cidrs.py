import unittest
from collect_mesh_cidrs import collect

def host(name):
    return {"host": name, "addresses": [{"addr_info": [{"local": "192.168.1.2", "prefixlen": 24}]}], "routes": [{"dst": "default"}, {"dst": "10.8.0.0/24"}], "docker_ipam": [[{"Subnet": "172.17.0.0/16"}]]}

class CollectTests(unittest.TestCase):
    def test_normalize(self):
        self.assertEqual(collect([host("ovh"), host("hostbrr")]), ["10.8.0.0/24", "172.17.0.0/16", "192.168.1.0/24"])
    def test_missing_host(self):
        with self.assertRaises(ValueError):
            collect([host("ovh")])
    def test_duplicate_host(self):
        with self.assertRaises(ValueError):
            collect([host("ovh"), host("ovh")])
    def test_invalid_subnet(self):
        h = host("ovh")
        h["docker_ipam"] = [[{"Subnet": "invalid"}]]
        with self.assertRaises(ValueError):
            collect([h, host("hostbrr")])
