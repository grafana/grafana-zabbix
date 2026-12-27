package zabbix

import (
	"encoding/json"

	"github.com/grafana/grafana-plugin-sdk-go/backend"
)

func convertTo(value json.RawMessage, result interface{}) error {
	err := json.Unmarshal(value, result)
	if err != nil {
		backend.Logger.Debug("Error unmarshalling JSON", "error", err, "result", result)
		return err
	}

	return nil
}
