import json
import logging
from typing import Dict, Any, List
from backend.evaluation.metrics import evaluate_retrieval

logger = logging.getLogger("self_learning_agent.evaluator")


class Evaluator:
    """
    Evaluator for measuring agent retrieval accuracy, validation scenarios,
    and candidate rule regression checks.
    """

    def __init__(
        self,
        scenarios_path: str = "evaluations/scenarios.json",
        validation_scenarios_path: str = "evaluations/validation_scenarios.json",
    ):
        self.scenarios_path = scenarios_path
        self.validation_scenarios_path = validation_scenarios_path

    def load_scenarios(self, path: str | None = None) -> List[Dict[str, Any]]:
        """Load evaluation scenario benchmarks."""
        target = path or self.scenarios_path
        try:
            with open(target, "r", encoding="utf-8") as f:
                data = json.load(f)
                return data if isinstance(data, list) else []
        except Exception as e:
            logger.error(f"Error loading scenarios from {target}: {e}")
            return []

    def load_validation_scenarios(self) -> List[Dict[str, Any]]:
        """Load independent behavioral & relevance validation scenarios."""
        return self.load_scenarios(self.validation_scenarios_path)

    def evaluate_retrieval_suite(self, results: List[Dict[str, Any]]) -> Dict[str, Any]:
        """Calculates quantitative precision metrics for retrieval benchmarks."""
        return evaluate_retrieval(results)
