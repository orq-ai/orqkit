import json, sys
from importlib.metadata import version

if version('evaluatorq') != '1.85.0':
    raise SystemExit('Use evaluatorq v1.85.0, commit a59c3a862dcb6a991ba660fe1bd13f56838b73ed')

from evaluatorq.redteam.run_config import RedTeamCliConfig
from evaluatorq.redteam.contracts import RedTeamReport
from evaluatorq.simulation.run_config import SimulateCliConfig, GenerateAndSimulateCliConfig
from evaluatorq.simulation.contracts import SimulationRun


def fields(schema):
    return {
        'title': schema['title'],
        'additionalProperties': schema.get('additionalProperties', True),
        'required': sorted(schema.get('required', [])),
        'defaults': {k: v['default'] for k, v in schema['properties'].items() if 'default' in v},
        'properties': sorted(schema['properties']),
    }


out = {
  'RedTeamCliConfig': fields(RedTeamCliConfig.model_json_schema(mode='validation')),
  'RedTeamReport': fields(RedTeamReport.model_json_schema(mode='serialization')),
  'SimulateCliConfig': fields(SimulateCliConfig.model_json_schema(mode='validation')),
  'GenerateAndSimulateCliConfig': fields(GenerateAndSimulateCliConfig.model_json_schema(mode='validation')),
  'SimulationRun': fields(SimulationRun.model_json_schema(mode='serialization')),
}
json.dump(out, sys.stdout, indent=2, sort_keys=True)
sys.stdout.write('\n')
